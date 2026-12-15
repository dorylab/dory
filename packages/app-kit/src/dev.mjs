import { execFile } from 'node:child_process';
import { existsSync, watch } from 'node:fs';
import { promisify } from 'node:util';
import { resolve } from 'node:path';
import { compile, isNext, pages, refresh } from './compile.mjs';
import { pair, socketDirectory } from './desktop.mjs';
import { sampleDirectory } from './driver.mjs';

export async function doctor({ root, channel, manifest }) {
    console.log('Node', process.version, process.platform, process.arch);
    console.log('Project', root, isNext(root) ? '(Next.js static export)' : '(Vite)');
    const required = isNext(root) ? ['frontend/package.json', 'frontend/node_modules/next'] : ['tsconfig.json', ...pages(manifest).map(page => '.' + page + 'index.html')];
    if (manifest.driver) {
        const entry = manifest.driver.entry;
        const ts = entry.replace(/\.cjs$/, '.ts');
        required.push(existsSync(resolve(root, ts)) ? ts : entry);
        console.log('Sample directory:', existsSync(sampleDirectory(root)) ? sampleDirectory(root) : 'missing. Create fixtures before preview.');
    }
    const missing = required.filter(file => !existsSync(resolve(root, file)));
    if (missing.length) throw Error('Missing ' + missing.join(', ') + '. Check the project and install its dependencies.');
    console.log('✓ Project entries');
    if (process.platform !== 'darwin' || process.arch !== 'arm64') {
        console.log('Use npm run preview. Desktop app development currently requires macOS Apple Silicon.');
        return;
    }
    await socketDirectory();
    console.log('✓ Private socket directory');
    const name = channel === 'beta' ? 'Dory Beta' : 'Dory';
    const bundle = ['/Applications/', process.env.HOME + '/Applications/'].find(dir => existsSync(dir + name + '.app'));
    console.log(bundle ? '✓ Desktop installation: ' + bundle + name + '.app' : 'No ' + name + ' installation detected. Install Dory or use npm run preview.');
}

async function launch(url) {
    if (process.env.DORY_DEV_NO_OPEN === '1') return;
    const [file, ...args] = process.platform === 'darwin' ? ['open', url] : process.platform === 'win32' ? ['rundll32.exe', 'url.dll,FileProtocolHandler', url] : ['xdg-open', url];
    await promisify(execFile)(file, args);
}

function buildSnapshot(project, manifest, assets, revision, previous) {
    for (const path of pages(manifest)) {
        if (!assets[path + 'index.html']) throw Error('Missing exported page: ' + path);
    }
    const update = JSON.stringify(previous?.manifest) === JSON.stringify(manifest) ? refresh(previous.assets, assets, revision) : undefined;
    const snapshot = { type: 'build', project, revision, manifest, assets, update };
    if (Buffer.byteLength(JSON.stringify(snapshot)) > 64 * 1024 * 1024) throw Error('Development bundle exceeds 64 MiB. Reduce public assets.');
    return snapshot;
}

export async function start({ root, readManifest, manifest, browser, desktop, directory, scheme, channel }) {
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
    function stop() {
        if (closed) return;
        closed = true;
        clearTimeout(timer);
        clearTimeout(driverTimer);
        controller.abort();
        watcher?.close();
        host?.close();
        preview?.close();
        if (process.stdin.isTTY) {
            process.stdin.setRawMode(false);
            process.stdin.pause();
        }
    }
    process.once('SIGTERM', stop);
    process.once('SIGINT', stop);
    function report(error) {
        if (closed) return;
        const message = (error.message ?? String(error)).slice(0, 8192);
        console.error(message);
        host?.send({ type: 'error', message });
        preview?.error(message);
    }
    let opening;
    async function openBrowser() {
        if (!preview) {
            opening ??= import('./preview.mjs').then(({ createPreview }) => createPreview({ root, snapshot }));
            preview = await opening;
            if (closed) return preview.close();
            console.log('Browser preview (sample data only)', preview.url);
        }
        await launch(preview.url).catch(() => console.log('Open ' + preview.url + ' in a browser.'));
    }
    // Coalesce saves, especially during a long static export. Only publish
    // complete successful snapshots. A stale or failed build is never served.
    let building = false;
    async function rebuild() {
        if (building || closed) return;
        building = true;
        let sequence;
        do {
            clearTimeout(timer);
            sequence = revision;
            try {
                const next = await readManifest();
                const assets = await compile(root, controller.signal, next);
                if (sequence !== revision || closed) continue;
                const build = buildSnapshot(root, next, assets, sequence, current);
                if (current && JSON.stringify(current.manifest) !== JSON.stringify(next)) host?.revoke();
                current = build;
                host?.send(build);
                preview?.publish(build);
                console.log('Build #' + sequence, build.update ? 'hot update' : 'reload');
            } catch (error) {
                if (sequence === revision) report(error);
            }
        } while (!closed && revision !== sequence);
        building = false;
    }
    function restartDriver() {
        host?.restart();
        preview?.restart();
    }
    function reload() {
        if (!current) return;
        current = { ...current, revision: ++revision, update: undefined };
        host?.send(current);
        preview?.publish(current);
    }
    try {
        const next = isNext(root);
        console.log('Building ' + (next ? 'Next.js static export' : 'Vite development assets') + '…');
        await rebuild();
        if (closed) return;
        if (!current) throw Error('Fix the initial build error and run the command again.');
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
                !path.endsWith('index.html') &&
                !/^(?:dory\.manifest\.json|vite\.config\.\w+)$/.test(path)
            )
                return;
            if (path.endsWith('.tsbuildinfo') || path.endsWith('next-env.d.ts')) return;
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
            });
            if (closed) return host.close();
            console.log('Dory dev ready', host.url);
            try {
                await launch(host.url);
            } catch {
                host.close();
                host = undefined;
                if (desktop) throw Error('Could not open Dory. Run npm run doctor or npm run preview.');
                console.log('Dory unavailable. Opening browser preview with sample data.');
            }
        } else if (desktop) throw Error('Desktop debugging requires macOS Apple Silicon.');
        if (closed) return;
        if (!host) await openBrowser();
        if (closed) return;
        console.log('Hot reload enabled. [r] Reload  [b] Browser preview  [d] Diagnose  [q] Stop');
        if (process.stdin.isTTY) {
            process.stdin.setRawMode(true);
            process.stdin.resume();
            process.stdin.on('data', chunk => {
                const key = chunk.toString();
                if (key === 'q' || key === '\x03') stop();
                if (key === 'b') void openBrowser().catch(report);
                if (key === 'd') void doctor({ root, channel, manifest: current.manifest }).catch(report);
                if (key === 'r') reload();
            });
        }
    } catch (error) {
        stop();
        throw error;
    }
}
