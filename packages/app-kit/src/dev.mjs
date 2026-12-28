import { execFile } from 'node:child_process';
import { existsSync, watch } from 'node:fs';
import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { promisify } from 'node:util';
import { join, relative, resolve } from 'node:path';
import { checkFrontend } from './backend.mjs';
import { compile, pages, refresh } from './compile.mjs';
import { pair, socketDirectory } from './desktop.mjs';
import { launchDriver, sampleDirectory } from './driver.mjs';
import { contractDigest, serializeArtifact } from './execution.mjs';
import { checkProject, explorerEntry, readProject } from './project.mjs';
import { issue } from './i18n.mjs';

export async function doctor({ root, channel, manifest, output: { log, t } }) {
    const project = await readProject(root);
    const diagnostics = {
        node: process.version,
        platform: process.platform,
        arch: process.arch,
        project: project.config.frontend ? 'vite' : 'driverOnly',
        desktopSupported: process.platform === 'darwin' && process.arch === 'arm64',
        desktopInstalled: false,
    };
    log('Node', process.version, process.platform, process.arch);
    log(t('project'), root, '(' + t(diagnostics.project) + ')');
    const required = ['tsconfig.json', 'dory.config.json'];
    if (project.config.frontend) required.push('vite.config.ts', 'frontend/tsconfig.json', ...pages(manifest).map(page => 'frontend' + page + 'index.html'));
    if (manifest.backend) {
        diagnostics.backend = Object.keys(manifest.backend.methods);
        diagnostics.toolchain = await project.toolchain.detect(project);
        diagnostics.runtime = { id: manifest.backend.runtime, abiVersion: manifest.backend.abiVersion };
        required.push(project.config.backend.entry, project.config.backend.contract, 'node_modules/@getdory/app-backend');
    }
    if (manifest.driver) {
        required.push('driver/src/index.ts', 'driver/tsconfig.json');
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

async function driverFingerprint(root) {
    const base = join(root, 'driver');
    const hash = createHash('sha256');
    const files = await readdir(join(base, 'src'), { recursive: true, withFileTypes: true });
    const paths = files.filter(file => file.isFile()).map(file => relative(base, join(file.parentPath, file.name)));
    for (const file of [...paths.sort(), 'package.json', 'package-lock.json']) {
        const bytes = await readFile(join(base, file));
        hash.update(file).update(createHash('sha256').update(bytes).digest());
    }
    return hash.digest('hex');
}

function buildSnapshot(project, manifest, assets, revision, previous, backend, driverDigest, started, restart) {
    for (const path of pages(manifest)) {
        if (!assets[path + 'index.html']) throw issue('MISSING_PAGE', path);
    }
    const digests = {
        frontendDigest: previous?.assets === assets ? previous.frontendDigest : contractDigest(assets),
        manifestDigest: contractDigest(manifest),
        driverDigest,
        backendDigest: backend?.digest,
        contractDigest: backend && contractDigest(backend.contract),
    };
    const compatible =
        previous && !restart && previous.manifestDigest === digests.manifestDigest && previous.contractDigest === digests.contractDigest && previous.driverDigest === driverDigest;
    const update = compatible ? refresh(previous.assets, assets, revision) : undefined;
    const buildDurationMs = Math.round(performance.now() - started);
    const snapshot = { type: 'build', project, revision, manifest, assets, update, backend, ...digests, buildDurationMs };
    if (Buffer.byteLength(JSON.stringify({ ...snapshot, backend: backend && serializeArtifact(backend) })) > 64 * 1024 * 1024) throw issue('DEV_BUNDLE_SIZE');
    return snapshot;
}

export async function start({ root, readManifest, manifest, browser, desktop, directory, remoteConfig, scheme, channel, output }) {
    const { t, log, locale, emit } = output;
    let current,
        host,
        preview,
        timer,
        watcher,
        closed = false;
    let revision = 1;
    const controller = new AbortController();
    const snapshot = () => current;
    function stop(reason = 'closed') {
        if (closed) return;
        closed = true;
        clearTimeout(timer);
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
            opening ??= import('./preview.mjs').then(({ createPreview }) => createPreview({ root, snapshot, locale, emit, remoteConfig }));
            preview = await opening;
            if (closed) return preview.close();
            log(t('browser'), preview.url);
            emit('ready', { target: 'browser', url: preview.url, sample: !remoteConfig, hmr: preview.hmr, revision: current.revision });
        }
        await launch(preview.url).catch(() => log(t('open'), preview.url));
    }
    // Accumulate changes until the entire candidate passes. A failed build
    // never loses its dirty flags, even if the next save is in another target.
    let building = false;
    const dirty = new Set();
    const cache = new Map();
    let watchFiles = [];
    async function rebuild() {
        if (building || closed) return;
        building = true;
        let sequence;
        do {
            clearTimeout(timer);
            sequence = revision;
            const started = performance.now();
            try {
                const next = await readManifest();
                const project = await readProject(root);
                const full = !current || dirty.has('project');
                const backendDirty = full || dirty.has('backend');
                const uiDirty = full || dirty.has('frontend') || dirty.has('vite');
                const driverDirty = full || dirty.has('driver');
                const restart = dirty.has('vite') || dirty.has('shared');
                const verifiedContract = !full && !dirty.has('contract') && !dirty.has('shared') ? current.backend?.contract : undefined;
                const [assets, backend, driverDigest] = await Promise.all([
                    !uiDirty ? current.assets : project.config.frontend ? compile(root, controller.signal, next) : { '/index.html': Buffer.from(explorerEntry).toString('base64') },
                    backendDirty ? project.toolchain?.build(project, { development: true, verifiedContract }) : current.backend,
                    next.driver && driverDirty ? driverFingerprint(root) : current?.driverDigest,
                ]);
                if (sequence !== revision || closed) continue;
                const changedContract = backend && contractDigest(backend.contract) !== current?.contractDigest;
                if (full || restart || driverDirty || changedContract) await checkProject(root, next, backend);
                else {
                    if (uiDirty && project.config.frontend) await checkFrontend(root);
                    if (backendDirty) await project.toolchain?.check(project, { cache, backendOnly: !!verifiedContract });
                }
                if (sequence !== revision || closed) continue;
                const changedDriver = !!current && !!driverDigest && current.driverDigest !== driverDigest;
                if (changedDriver) {
                    const probe = launchDriver(root, next.driver, sampleDirectory(root));
                    try {
                        await probe.request('hello');
                    } finally {
                        probe.close();
                    }
                }
                if (sequence !== revision || closed) continue;
                const build = buildSnapshot(root, next, assets, sequence, current, backend, driverDigest, started, restart);
                if (restart) await preview?.configure();
                if (sequence !== revision || closed) continue;
                const metrics = {
                    revision: sequence,
                    toolchain: project.toolchain?.language,
                    runtime: backend?.runtime,
                    abiVersion: backend?.abiVersion,
                    backendDigest: backend?.digest,
                    contract: build.contractDigest,
                    buildDurationMs: build.buildDurationMs,
                };
                if (backendDirty && backend) {
                    emit('backend-built', { ...metrics, methods: Object.keys(next.backend.methods) });
                    log('✓ ' + t('backendReady'));
                }
                if (current && current.manifestDigest !== build.manifestDigest) host?.revoke();
                if (changedDriver) {
                    host?.reset();
                    log(t('driverRestart'));
                    emit('driver-restart', { revision: sequence });
                }
                const event = !current ? 'built' : build.update ? 'hot-update' : 'reload';
                const navigation = !current || restart || changedDriver || changedContract || build.manifestDigest !== current.manifestDigest;
                current = build;
                watchFiles = project.toolchain?.watchFiles(project) ?? [];
                dirty.clear();
                host?.send(build);
                // Native Vite HMR has its own module graph. Never force an iframe
                // reload merely because the Desktop snapshot's chunks changed.
                preview?.publish(build, { navigation, changedDriver });
                log('#' + sequence, t(build.update ? 'hot' : 'reload'));
                emit(event, metrics);
            } catch (error) {
                if (sequence !== revision || closed) continue;
                if (!current) throw error;
                report(error);
            }
        } while (!closed && revision !== sequence);
        building = false;
    }
    function reload() {
        if (!current) return;
        current = { ...current, revision: ++revision, update: undefined };
        host?.send(current);
        preview?.publish(current);
        emit('reload', { revision });
    }
    try {
        process.env.NODE_ENV = 'development';
        log(t('compiling') + ' · ' + t((await readProject(root)).config.frontend ? 'vite' : 'driverOnly') + '…');
        await rebuild();
        if (closed) return;
        watcher = watch(root, { recursive: true, signal: controller.signal }, (_, filename) => {
            if (!filename) return;
            const path = filename.replaceAll('\\', '/');
            if (/(^|\/)(?:node_modules|\.|(?:dist|out)(?:\/|$))/.test(path)) return;
            if (path.endsWith('.tsbuildinfo')) return;
            if (path === 'vite.config.ts') dirty.add('vite');
            else if (/^(?:dory\.(?:manifest|config)\.json|.*tsconfig(?:\.[^/]+)?\.json)$/.test(path)) dirty.add('project');
            else if (current.manifest.driver && path.startsWith('driver/')) dirty.add('driver');
            else if (path.startsWith('frontend/')) dirty.add('frontend');
            else if (watchFiles.some(file => path === file || path.startsWith(file + '/'))) {
                dirty.add('backend');
                if (path === 'shared/contract.ts') dirty.add('contract');
                else if (path.startsWith('shared/')) {
                    dirty.add('shared');
                    dirty.add('frontend');
                }
            } else return;
            revision++;
            clearTimeout(timer);
            timer = setTimeout(rebuild, 50);
        });
        watcher.on('error', report);
        if (!browser && process.platform === 'darwin' && process.arch === 'arm64') {
            host = await pair({
                root,
                scheme,
                snapshot,
                remoteConfig,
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
