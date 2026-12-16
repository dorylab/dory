import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfigFromFile } from 'vite';
import { frontendBoundary } from './backend.mjs';
import { issue } from './i18n.mjs';

const modules = 'node_modules';
const privateFile =
    /(?:^|\/)(?:\.[^/]*|backend|driver|fixtures|out|__tests__|tests?|secrets?|credentials?)(?:\/|$)|\.(?:env|key|pfx|pem|p12|crt|node|wasm|map)$|(?:^|\/)(?:package(?:-lock)?|tsconfig(?:\.[^/]+)?|dory\.(?:config|manifest))\.json$/i;
const sharedFile = /^(?!contract\.)[^/].*\.(?:ts|js|mjs|json)$/;
const clean = value => value.split(/[?#]/, 1)[0];
const nameIn = (dir, file) => relative(dir, file).split(sep).join('/');
const within = (dir, file) => {
    const name = nameIn(dir, file);
    return !isAbsolute(name) && name !== '..' && !name.startsWith('../');
};
const viteClient = fileURLToPath(new URL('../client/', import.meta.resolve('vite')));

// A dev client can construct a URL without importing it first. Apply the
// same realpath policy to HTTP requests, imported modules and public files.
export function frontendFiles(root) {
    const frontend = join(root, 'frontend');
    const shared = join(root, 'shared');
    const cache = join(root, '.dory/cache/vite');
    const pkg = join(root, 'package.json');
    const direct = existsSync(pkg) ? Object.keys(JSON.parse(readFileSync(pkg, 'utf8')).dependencies ?? {}) : [];
    const dependencies = [];
    for (let dir = root; ; dir = resolve(dir, '..')) {
        const path = join(dir, modules);
        if (existsSync(path)) dependencies.push(path);
        if (dir === resolve(dir, '..')) break;
    }
    function permits(path, fromHttp = false) {
        if (within(viteClient, path)) return true;
        if (within(cache, path)) return /^deps\/[@\w.-]+\.js$/.test(nameIn(cache, path));
        if (within(frontend, path)) {
            const file = nameIn(frontend, path);
            return !privateFile.test(file) && !file.split('/').includes(modules);
        }
        if (within(shared, path)) {
            const file = nameIn(shared, path);
            return !privateFile.test(file) && sharedFile.test(file);
        }
        return dependencies.some(dir => {
            if (!within(dir, path)) return false;
            const name = nameIn(dir, path);
            if (privateFile.test(name)) return false;
            if (!fromHttp) return true;
            return /\.(?:css|woff2?|svg|png|jpe?g|webp)$/.test(name) && direct.some(pkg => name.startsWith(pkg + '/'));
        });
    }
    function assertAllowed(path, fromHttp = false) {
        const file = resolve(clean(path));
        if (!permits(file, fromHttp)) throw issue('PRIVATE_IMPORT', nameIn(root, file));
        if (existsSync(file)) {
            const real = realpathSync(file);
            if (real !== file || !permits(real, fromHttp)) throw issue('PRIVATE_IMPORT', nameIn(root, file));
        }
    }
    return { assertAllowed, frontend, shared, cache, allow: [frontend, shared, cache, viteClient, ...dependencies] };
}

// The in-memory Desktop and package builds use write:false. Copy static assets
// explicitly so they have the same boundaries as files served through Vite.
export async function frontendPublicFiles(root) {
    const { assertAllowed, frontend } = frontendFiles(root);
    const dir = join(frontend, 'public');
    if (!existsSync(dir)) return {};
    assertAllowed(dir);
    const assets = {};
    for (const file of await readdir(dir, { recursive: true, withFileTypes: true })) {
        if (file.isSymbolicLink()) throw issue('LINK_IN_EXPORT');
        if (!file.isFile()) continue;
        const path = join(file.parentPath, file.name);
        assertAllowed(path);
        if (/\.(?:[cm]?tsx?|jsx|doryapp)$/i.test(file.name)) throw issue('PRIVATE_IMPORT', file.name);
        assets['/' + nameIn(dir, path)] = await readFile(path, 'base64');
    }
    return assets;
}

// Vite config and plugins are local developer tools. The app cannot configure
// the listener, proxy, dev credentials, env files or backend runtime from here.
export async function appViteConfig(root, command, mode = command === 'serve' ? 'development' : 'production') {
    const { assertAllowed, frontend, cache } = frontendFiles(root);
    const loaded = await loadConfigFromFile({ command, mode }, join(root, 'vite.config.ts'), root, 'silent');
    const { config } = loaded;
    const boundary = {
        name: 'dory:frontend-files',
        enforce: 'pre',
        load(id) {
            if (isAbsolute(id) && !id.includes('\0') && existsSync(clean(id))) assertAllowed(id);
        },
        transform(_code, id) {
            if (isAbsolute(id) && !id.includes('\0') && existsSync(clean(id))) assertAllowed(id);
        },
    };
    return {
        ...config,
        root: frontend,
        mode,
        configFile: false,
        envDir: false,
        envPrefix: '__DORY_NO_CLIENT_ENV__',
        cacheDir: cache,
        publicDir: 'public',
        appType: 'mpa',
        server: {},
        legacy: { skipWebSocketTokenCheck: false },
        logLevel: 'silent',
        clearScreen: false,
        resolve: { ...config.resolve, preserveSymlinks: false, dedupe: [...new Set(['react', 'react-dom', ...(config.resolve?.dedupe ?? [])])] },
        plugins: [boundary, frontendBoundary(root), ...(config.plugins ?? [])],
        build: { ...config.build, write: false, sourcemap: false, copyPublicDir: false },
    };
}
