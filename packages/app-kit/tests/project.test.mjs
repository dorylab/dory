import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdir, mkdtemp, writeFile, rm, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { catalogSchema, manifestSchema, resolveProjectManifest, supportsBackend } from '@getdory/app-protocol';
import { clientTypes } from '../src/generate.mjs';
import { readProject } from '../src/project.mjs';
import { resolveToolchain } from '../src/backend.mjs';
import { checkTarget } from '../src/typescript.mjs';
import source from '../../../tests/fixtures/apps/extension/dory.manifest.json' with { type: 'json' };
import { sealArtifact } from '../../app-runtime/src/contracts/artifact.mjs';
import { minimalProject } from './fixture.mjs';

async function scratch(t) {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'kit-standards-')));
    t.after(() => rm(root, { recursive: true, force: true }));
    return root;
}
test('unregistered toolchains, old projects and executable fields fail closed', async t => {
    for (const language of ['rust', 'go', 'python', 'node', '__proto__']) assert.throws(() => resolveToolchain(language), { code: 'UNSUPPORTED_BACKEND_LANGUAGE' });
    const root = await scratch(t);
    await minimalProject(root, { ...source, schemaVersion: 1 });
    await assert.rejects(readProject(root), { code: 'INVALID_MANIFEST' });
    await writeFile(join(root, 'dory.manifest.json'), JSON.stringify(source));
    await writeFile(join(root, 'dory.config.json'), JSON.stringify({ backend: { language: 'python' } }));
    await assert.rejects(readProject(root), { code: 'UNSUPPORTED_BACKEND_LANGUAGE' });
    const methods = { compute: { views: ['events'], permissions: [] } };
    const release = resolveProjectManifest({ ...source, backend: { methods } });
    assert.equal(release.backend.abiVersion, 1);
    assert.throws(() => resolveProjectManifest(release));
    assert.throws(() => manifestSchema.parse({ ...release, backend: { methods } }));
    assert.throws(() => catalogSchema.parse({ schemaVersion: 1, revision: 1, apps: [] }));
    assert.ok(!supportsBackend({ ...release.backend, abiVersion: 2 }));
});
test('ES-only compilation rejects host globals, node import and other project roots', async t => {
    const root = await scratch(t);
    await mkdir(join(root, 'backend/src'), { recursive: true });
    await mkdir(join(root, 'driver/src'), { recursive: true });
    await writeFile(join(root, 'driver/src/index.ts'), 'export const foo = 1;');
    await writeFile(
        join(root, 'backend/tsconfig.json'),
        JSON.stringify({ compilerOptions: { lib: ['ES2022'], types: [], module: 'ESNext', moduleResolution: 'Bundler', strict: true }, include: ['src'] }),
    );
    for (const input of ['document.title', 'process.env.KEY', 'fetch("/")', 'import fs from "node:fs"', 'import {foo} from "../../driver/src"']) {
        await writeFile(join(root, 'backend/src/index.ts'), input);
        assert.throws(
            () => checkTarget(root, 'backend'),
            e => ['TYPECHECK_FAILED', 'PRIVATE_IMPORT', 'BACKEND_IMPORT'].includes(e.code),
        );
    }
});
test('binary-only test toolchain produces usable frontend types with no handler sources', async t => {
    const root = await scratch(t);
    const artifact = { runtime: 'fixture', abiVersion: 7, entry: 'artifact.bin', contract: 'contract.json' };
    /** @satisfies {import('../toolchain.mjs').BackendToolchain} */
    const fixture = {
        language: 'fixture',
        artifact,
        async detect() {
            return { language: this.language, version: '1', available: true };
        },
        async check() {
            return [];
        },
        watchFiles() {
            return [];
        },
        async generateContract() {
            const count = { type: 'integer' };
            return {
                contractVersion: 1,
                methods: {
                    analyze: {
                        input: { type: 'object', properties: { size: count, label: { type: ['string', 'null'] } }, required: ['size'], additionalProperties: false },
                        output: count,
                        progress: count,
                        chunk: { type: 'array', items: { type: 'boolean' } },
                    },
                },
            };
        },
        async build() {
            const definition = { ...artifact, methods: { analyze: { views: ['events'], permissions: [] } } };
            return sealArtifact(definition, new Map([[artifact.entry, Uint8Array.of(255, 2, 0)]]), await this.generateContract());
        },
    };
    const { contract, digest, files } = await fixture.build();
    assert.match(digest, /^[a-f0-9]{64}$/);
    assert.equal(files.get(artifact.entry)[0], 255);
    assert.equal((await fixture.detect()).available, true);
    assert.deepEqual(await fixture.check(), []);
    assert.deepEqual(fixture.watchFiles(), []);
    const types = clientTypes(contract);
    assert.doesNotMatch(types, /zod|_output/i);
    await minimalProject(root, source);
    await writeFile(
        join(root, 'frontend/src/main.ts'),
        types + '\nconst ok:BackendMethods["analyze"]["input"]={size:2};\n// @ts-expect-error incorrect data\nconst bad:BackendMethods["analyze"]["chunk"]=["bad"];',
    );
    checkTarget(root, 'frontend');
});

test('projects with local pages still require a frontend, and only drivers can import the root manifest', async t => {
    const root = await scratch(t);
    await minimalProject(root, source);
    await writeFile(join(root, 'dory.config.json'), JSON.stringify({ development: { data: 'fixtures/data', services: 'fixtures/services' } }));
    await assert.rejects(readProject(root), { code: 'INVALID_PROJECT' });
    for (const target of ['frontend', 'driver']) {
        const project = join(root, target);
        await writeFile(
            join(project, 'tsconfig.json'),
            JSON.stringify({
                compilerOptions: { strict: true, module: 'ESNext', moduleResolution: 'Bundler', resolveJsonModule: true, types: [], lib: ['ES2022'], skipLibCheck: true },
                files: ['entry.ts'],
            }),
        );
        const entry = join(project, 'entry.ts');
        await writeFile(entry, 'import manifest from "../dory.manifest.json"; export default manifest;');
        if (target === 'driver') checkTarget(root, target);
        else assert.throws(() => checkTarget(root, target), { code: 'PRIVATE_IMPORT' });
        await writeFile(entry, 'import config from "../dory.config.json"; export default config;');
        assert.throws(() => checkTarget(root, target), { code: 'PRIVATE_IMPORT' });
    }
});
