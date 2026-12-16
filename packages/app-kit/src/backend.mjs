import { isBuiltin } from 'node:module';
import { lstat, readFile, realpath } from 'node:fs/promises';
import { basename, join, relative, resolve } from 'node:path';
import { build } from 'esbuild';
import ts from 'typescript';
import { javascriptArtifact, parseBackendContract } from '@getdory/app-protocol';
import { checkTarget } from './typescript.mjs';
import { issue } from './i18n.mjs';

const blockedAsset = /(?:^|\/)(?:\.env(?:\.|$)|[^/]+\.(?:key|pfx|pem|p12|node|wasm)$)/i;
const relativeName = (root, path) => relative(root, path.split('?')[0]).replaceAll('\\', '/');

// Apply to resolved paths as well as imports so aliases and ?raw imports cannot
// move backend sources into a publicly served Vite asset.
function guardFrontend(root, id) {
    const name = relativeName(root, id);
    if (/^(?:backend|driver|fixtures\/services)\//.test(name) || blockedAsset.test(name)) throw issue('PRIVATE_IMPORT', name);
}

export const frontendBoundary = root => ({
    name: 'dory:frontend-boundary',
    enforce: 'pre',
    load(id) {
        guardFrontend(root, id);
    },
    transform(_code, id) {
        guardFrontend(root, id);
    },
});

function inspectModule(file, source, check) {
    const node = ts.createSourceFile(file, source, ts.ScriptTarget.Latest);
    function visit(item) {
        if (ts.isImportDeclaration(item) || ts.isExportDeclaration(item)) {
            if (item.moduleSpecifier) check(item.moduleSpecifier.text);
        } else if (ts.isCallExpression(item) && (item.expression.kind === ts.SyntaxKind.ImportKeyword || item.expression.getText(node) === 'require')) {
            check(item.arguments[0] && ts.isStringLiteral(item.arguments[0]) ? item.arguments[0].text : undefined, true);
        }
        ts.forEachChild(item, visit);
    }
    visit(node);
}

export async function checkFrontend(root) {
    const directory = join(root, 'frontend', 'src');
    const files = ts.sys.readDirectory(directory, ['.ts', '.tsx', '.js', '.jsx', '.mjs'], ['node_modules', 'out']);
    for (const path of files) {
        const resolved = await realpath(path);
        guardFrontend(root, resolved);
        inspectModule(path, await readFile(path, 'utf8'), specifier => {
            if (!specifier || !specifier.startsWith('.')) return;
            guardFrontend(root, resolve(path, '..', specifier));
        });
    }
}

const limit = 4 * 1024 * 1024;
async function source(root, path) {
    const full = join(root, path);
    const stat = await lstat(full);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > limit || (await realpath(full)) !== full) throw issue('INVALID_FILE', path);
    return full;
}

function backendGuard(root) {
    return {
        name: 'dory:backend-boundary',
        setup(build) {
            build.onResolve({ filter: /.*/ }, args => {
                if (isBuiltin(args.path) || args.kind === 'dynamic-import' || args.kind === 'require-resolve' || blockedAsset.test(args.path))
                    throw issue('BACKEND_IMPORT', args.path);
            });
            build.onLoad({ filter: /.*/ }, async ({ path }) => {
                const name = relativeName(root, path);
                if (blockedAsset.test(name)) throw issue('BACKEND_IMPORT', name);
                if (name.startsWith('node_modules/')) {
                    if ((await realpath(path)) !== path) throw issue('BACKEND_IMPORT', name);
                    return;
                }
                if (!/^(backend|shared)\//.test(name)) throw issue('BACKEND_IMPORT', basename(path));
                const file = await source(root, name);
                if (!/\.[cm]?[jt]sx?$/.test(file)) return;
                inspectModule(path, await readFile(file, 'utf8'), (specifier, dynamic) => {
                    if (dynamic) throw issue('BACKEND_IMPORT', specifier ?? name);
                });
            });
        },
    };
}

async function readMocks(root, services = {}) {
    const mocks = Object.create(null);
    for (const [service, descriptor] of Object.entries(services)) {
        for (const operation of Object.keys(descriptor.operations)) {
            const name = 'fixtures/services/' + service + '/' + operation + '.json';
            let file;
            try {
                file = await source(root, name);
            } catch (error) {
                if (error.code === 'ENOENT') continue;
                throw error;
            }
            const value = JSON.parse(await readFile(file, 'utf8'));
            if (
                !value ||
                typeof value !== 'object' ||
                Array.isArray(value) ||
                (value.chunks !== undefined && (!Array.isArray(value.chunks) || value.chunks.some(v => typeof v !== 'string')))
            )
                throw issue('INVALID_FILE', name);
            (mocks[service] ??= Object.create(null))[operation] = { chunks: value.chunks, response: value.response };
        }
    }
    return mocks;
}

function buildOptions(root) {
    return {
        absWorkingDir: root,
        bundle: true,
        write: false,
        platform: 'neutral',
        preserveSymlinks: true,
        mainFields: ['module', 'main'],
        target: 'es2022',
        format: 'iife',
        minify: true,
        sourcemap: false,
        treeShaking: true,
        logLevel: 'silent',
        logOverride: { 'unsupported-dynamic-import': 'error', 'unsupported-require-call': 'error' },
        plugins: [backendGuard(root)],
    };
}
export const TypeScriptToolchain = {
    language: 'typescript',
    artifact: javascriptArtifact,
    async detect({ root }) {
        return { language: this.language, version: ts.version, available: ts.sys.fileExists(join(root, 'backend/src/index.ts')) };
    },
    async check({ root }, { cache, backendOnly = false } = {}) {
        for (const target of backendOnly ? ['backend'] : ['shared', 'backend']) checkTarget(root, target, undefined, cache);
        return [];
    },
    watchFiles: ({ config }) => [config.backend.entry, config.backend.contract, 'backend/src', 'shared', config.development.services],
    async generateContract({ root, manifest, config }) {
        const { evaluateGuest } = await import('./execution.mjs');
        await source(root, config.backend.contract);
        const schema = await build({
            ...buildOptions(root),
            stdin: {
                resolveDir: root,
                contents: [
                    "import { contract } from './shared/contract.ts';",
                    "import { generateContract } from '@getdory/app-backend/contract';",
                    'export default generateContract(contract);',
                ].join('\n'),
            },
            globalName: '__contract',
        });
        if (schema.outputFiles[0].contents.length > limit) throw issue('DEV_BUNDLE_SIZE');
        const raw = await evaluateGuest(schema.outputFiles[0].text + '\nreturn __contract.default;', undefined, 5000);
        return parseBackendContract(manifest.backend, raw);
    },
    async build(project, { development = false, verifiedContract } = {}) {
        const { root, manifest, config } = project;
        const { createArtifact, probeBackend } = await import('./execution.mjs');
        const entry = await source(root, config.backend.entry);
        const [backend, contract, mocks] = await Promise.all([
            build({ ...buildOptions(root), entryPoints: [entry], globalName: '__doryBackend', footer: { js: 'globalThis.__doryBackend = __doryBackend;' } }),
            (development && verifiedContract) || this.generateContract(project),
            development ? readMocks(root, manifest.backend.services) : undefined,
        ]);
        const artifact = createArtifact(manifest, backend.outputFiles[0].contents, contract, mocks);
        await probeBackend(manifest, artifact);
        return artifact;
    },
};

const supported = new Map([[TypeScriptToolchain.language, TypeScriptToolchain]]);
export function resolveToolchain(language) {
    if (!supported.has(language)) throw issue('UNSUPPORTED_BACKEND_LANGUAGE');
    return supported.get(language);
}

export async function compileBackend(root, manifest, development = false) {
    const { readProject } = await import('./project.mjs');
    const project = await readProject(root);
    if (!project.toolchain) return;
    try {
        return await project.toolchain.build({ ...project, manifest }, { development });
    } catch (error) {
        throw issue('BACKEND_BUILD_FAILED', undefined, error);
    }
}
