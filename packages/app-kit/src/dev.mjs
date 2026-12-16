import { execFile } from 'node:child_process';
import { existsSync, watch } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { resolve } from 'node:path';
import { compileBackend, checkFrontend } from './backend.mjs';
import { compile, isNext, pages, refresh } from './compile.mjs';
import { pair, socketDirectory } from './desktop.mjs';
import { sampleDirectory } from './driver.mjs';
import { issue } from './i18n.mjs';

export async function doctor({ root, channel, manifest, output: { log, t } }) {
    const diagnostics = {
        node: process.version,
        platform: process.platform,
        arch: process.arch,
        project: isNext(root) ? 'next' : 'vite',
        desktopSupported: process.platform === 'darwin' && process.arch === 'arm64',
        desktopInstalled: false,
    };
    log('Node', process.version, process.platform, process.arch);
    log(t('project'), root, '(' + t(diagnostics.project) + ')');
    const required = isNext(root) ? ['frontend/package.json', 'frontend/node_modules/next'] : ['tsconfig.json', ...pages(manifest).map(page => '.' + page + 'index.html')];
    if (manifest.backend) {
        diagnostics.backend = Object.keys(manifest.backend.methods);
        required.push('backend/index.ts', 'shared/contract.ts', 'node_modules/@getdory/app-backend');
    }
    if (manifest.driver) {
        const entry = manifest.driver.entry;
        const ts = entry.replace(/\.cjs$/, '.ts');
        required.push(existsSync(resolve(root, ts)) ? ts : entry);
        diagnostics.fixtures = existsSync(sampleDirectory(root));
        log(t('fixtures'), diagnostics.fixtures ? sampleDirectory(root) : t('noFixtures'));
    }
    const missing = required.filter(file => !existsSync(resolve(root, file)));
    if (missing.length) throw issue('MISSING_FILES', missing.join(', '));
    log('✓ ' + t('entries'));
    if (!diagnostics.desktopSupported) {
        log(t('DESKTOP_UNSUPPORTED'));
        return diagnostics;
    }
    await socketDirectory();
    log('✓ ' + t('socket'));
    const name = channel === 'beta' ? 'Dory Beta' : 'Dory';
    const bundle = ['/Applications/', process.env.HOME + '/Applications/'].find(dir => existsSync(dir + name + '.app'));
    diagnostics.desktopInstalled = !!bundle;
    log(bundle ? '✓ ' + t('desktop') + ' · ' + bundle + name + '.app' : t('noDesktop'));
    return diagnostics;
}

async function launch(url) {
    if (process.env.DORY_DEV_NO_OPEN === '1') {
        if (!url.startsWith('http://127.0.0.1:')) throw issue('DESKTOP_UNAVAILABLE');
        return;
    }
    const [file, ...args] = process.platform === 'darwin' ? ['open', url] : process.platform === 'win32' ? ['rundll32.exe', 'url.dll,FileProtocolHandler', url] : ['xdg-open', url];
    await promisify(execFile)(file, args);
}

function buildSnapshot(project, manifest, assets, revision, previous, backend) {
    for (const path of pages(manifest)) {
        if (!assets[path + 'index.html']) throw issue('MISSING_PAGE', path);
    }
    const update = JSON.stringify(previous?.manifest) === JSON.stringify(manifest) ? refresh(previous.assets, assets, revision) : undefined;
    if (update && backend && previous.backend !== backend && assets['/assets/app.js']) update.js = true;
    const snapshot = { type: 'build', project, revision, manifest, assets, update, backend };
    if (Buffer.byteLength(JSON.stringify(snapshot)) > 64 * 1024 * 1024) throw issue('DEV_BUNDLE_SIZE');
    return snapshot;
}

export async function start({ root, readManifest, manifest, browser, desktop, directory, scheme, channel, output }) {
    const { t, log, locale, emit } = output;
    let current,
        host,
        preview,
        timer,
        driverTimer,
        watcher,
        closed = false;
    let revision = 1;
    const controller = new AbortController();
    const snapshot = () => current;
    function stop(reason = 'closed') {
        if (closed) return;
        closed = true;
        clearTimeout(timer);
        clearTimeout(driverTimer);
        controller.abort();
        watcher?.close();
        host?.close();
        preview?.close();
        if (reason !== 'error') emit('stopped', { reason });
        if (process.stdin.isTTY) {
            process.stdin.setRawMode(false);
            process.stdin.pause();
        }
    }
    process.once('SIGTERM', () => stop('SIGTERM'));
    process.once('SIGINT', () => stop('SIGINT'));
    if (process.send) {
        process.once('disconnect', () => stop('disconnect'));
        process.channel.unref();
    }
    function report(error) {
        if (closed) return;
        const message = output.report(error, 'BUILD_FAILED', true);
        host?.send({ type: 'error', message });
        preview?.error(message);
    }
    let opening;
    async function openBrowser() {
        if (!preview) {
            opening ??= import('./preview.mjs').then(({ createPreview }) => createPreview({ root, snapshot, locale, emit }));
            preview = await opening;
            if (closed) return preview.close();
            log(t('browser'), preview.url);
            emit('ready', { target: 'browser', url: preview.url, sample: true });
        }
        await launch(preview.url).catch(() => log(t('open'), preview.url));
    }
    // Coalesce saves, especially during a long static export. Only publish
    // complete successful snapshots. A stale or failed build is never served.
    let building = false;
    let uiDirty = true;
    let backendDirty = true;
    let contractDirty = false;
    async function rebuild() {
        if (building || closed) return;
        building = true;
        let sequence;
        do {
            clearTimeout(timer);
            sequence = revision;
            try {
                const next = await readManifest();
                const [assets, backend] = await Promise.all([
                    uiDirty ? compile(root, controller.signal, next) : current.assets,
                    backendDirty ? compileBackend(root, next, true) : current.backend,
                    uiDirty && isNext(root) && checkFrontend(root, true),
                    contractDirty &&
                        next.backend &&
                        !isNext(root) &&
                        promisify(execFile)(process.execPath, [fileURLToPath(import.meta.resolve('typescript/bin/tsc')), '--noEmit', '-p', 'tsconfig.json'], {
                            cwd: root,
                            signal: controller.signal,
                        }).catch(error => {
                            throw issue('TYPECHECK_FAILED', String(error.stdout).slice(0, 1024), error);
                        }),
                ]);
                if (sequence !== revision || closed) continue;
                const build = buildSnapshot(root, next, assets, sequence, current, backend);
                if (backendDirty && backend) {
                    emit('backend-built', { revision: sequence, methods: Object.keys(next.backend.methods) });
                    log('✓ ' + t('backendReady'));
                }
                uiDirty = backendDirty = contractDirty = false;
                if (current && JSON.stringify(current.manifest) !== JSON.stringify(next)) host?.revoke();
                const event = !current ? 'built' : build.update ? 'hot-update' : 'reload';
                current = build;
                host?.send(build);
                preview?.publish(build);
                log('#' + sequence, t(build.update ? 'hot' : 'reload'));
                emit(event, { revision: sequence });
            } catch (error) {
                if (sequence !== revision || closed) continue;
                if (!current) throw error;
                report(error);
            }
        } while (!closed && revision !== sequence);
        building = false;
    }
    function restartDriver() {
        log(t('driverRestart'));
        emit('driver-restart');
        host?.restart();
        preview?.restart();
    }
    function reload() {
        if (!current) return;
        current = { ...current, revision: ++revision, update: undefined };
        host?.send(current);
        preview?.publish(current);
        emit('reload', { revision });
    }
    try {
        const next = isNext(root);
        log(t('compiling') + ' · ' + t(next ? 'next' : 'vite') + '…');
        await rebuild();
        if (closed) return;
        watcher = watch(root, { recursive: true, signal: controller.signal }, (_, filename) => {
            if (!filename) return;
            const path = filename.replaceAll('\\', '/');
            if (/(^|\/)(?:node_modules|\.|(?:dist|out)(?:\/|$))/.test(path)) return;
            if (path.startsWith('driver/')) {
                clearTimeout(driverTimer);
                if (current.manifest.driver) driverTimer = setTimeout(restartDriver, 120);
                return;
            }
            if (
                !path.startsWith(next ? 'frontend/' : 'src/') &&
                !path.startsWith('shared/') &&
                !path.startsWith('backend/') &&
                !path.startsWith('fixtures/services/') &&
                !path.endsWith('index.html') &&
                !/^(?:dory\.manifest\.json|vite\.config\.\w+)$/.test(path)
            )
                return;
            if (path.endsWith('.tsbuildinfo') || path.endsWith('next-env.d.ts')) return;
            const shared = path.startsWith('shared/');
            const backendOnly = path.startsWith('backend/') || path.startsWith('fixtures/services/');
            contractDirty ||= shared;
            backendDirty ||= backendOnly || shared || path === 'dory.manifest.json';
            uiDirty ||= !backendOnly;
            revision++;
            clearTimeout(timer);
            timer = setTimeout(rebuild, next ? 350 : 50);
        });
        watcher.on('error', report);
        if (!browser && process.platform === 'darwin' && process.arch === 'arm64') {
            host = await pair({
                root,
                scheme,
                snapshot,
                directory: directory ? resolve(root, directory) : sampleDirectory(root),
                onBrowser: openBrowser,
                onStop: stop,
                output,
            });
            if (closed) return host.close();
            try {
                await launch(host.url);
                if (!closed) {
                    log(t('pairing'));
                    emit('pairing', { target: 'desktop', channel });
                }
            } catch {
                host.close();
                host = undefined;
                if (desktop) throw issue('DESKTOP_UNAVAILABLE');
                log(t('fallback'));
            }
        } else if (desktop) throw issue('DESKTOP_UNSUPPORTED');
        if (closed) return;
        if (!host) await openBrowser();
        if (closed) return;
        log(t('shortcuts'));
        if (process.stdin.isTTY) {
            process.stdin.setRawMode(true);
            process.stdin.resume();
            process.stdin.on('data', chunk => {
                const key = chunk.toString();
                if (key === 'q' || key === '\x03') stop();
                if (key === 'b') void openBrowser().catch(report);
                if (key === 'd') void doctor({ root, channel, manifest: current.manifest, output }).catch(report);
                if (key === 'r') reload();
            });
        }
    } catch (error) {
        stop('error');
        throw error;
    }
}
