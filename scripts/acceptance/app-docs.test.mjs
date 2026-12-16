import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';

import { APP_API_VERSION, projectConfigSchema, projectManifestSchema } from '@getdory/app-protocol';

import { generateProject, readProject } from '../../packages/app-kit/src/project.mjs';
import { checkTarget } from '../../packages/app-kit/src/typescript.mjs';
import { syncDocs } from '../sync-app-docs.mjs';

const docs = 'packages/app-kit/docs';
const json = file => JSON.parse(readFileSync(file, 'utf8'));

test('localized reference snapshots match API, SDK, menus, tasks and typed examples', async t => {
    syncDocs({ check: true });
    const index = json(join(docs, 'index.json'));
    assert.equal(index.apiVersion, APP_API_VERSION);
    assert.equal(index.manifestSchemaVersion, 2);
    assert.equal(index.contractVersion, 1);
    assert.equal(index.sdkVersion, json('packages/app-sdk/package.json').version);
    assert.equal(index.kitVersion, json('packages/app-kit/package.json').version);
    assert.equal(index.backendVersion, json('packages/app-backend/package.json').version);
    for (const id of [
        'project.structure',
        'project.typescript',
        'project.dependencies',
        'project.quality',
        'frontend.vite',
        'frontend.hmr',
        'backend',
        'backend.contracts',
        'backend.generated',
        'backend.queries',
        'backend.storage',
        'backend.services',
        'backend.streaming',
        'backend.permissions',
        'backend.runtime',
        'backend.testing',
        'backend.packaging',
        'api.backend',
        'architecture.toolchain',
        'architecture.runtime',
        'architecture.capabilities',
    ])
        assert.ok(
            index.topics.some(topic => topic.id === id),
            id,
        );
    const labels = json('apps/web/components/app-development/guide.json');
    const en = Object.keys(json('packages/i18n/src/locales/en.json').AppDevelopment).sort();
    mkdirSync('.tmp', { recursive: true });
    const dir = mkdtempSync(resolve('.tmp/app-documentation-'));
    t.after(() => rmSync(dir, { force: true, recursive: true }));
    const examples = new Set();
    const configs = new Map();
    for (const folder of ['frontend', 'backend', 'shared']) mkdirSync(join(dir, folder));
    for (const locale of ['en', 'zh', 'ja', 'es']) {
        assert.deepEqual(Object.keys(json('packages/i18n/src/locales/' + locale + '.json').AppDevelopment).sort(), en);
        assert.match(labels[locale].task, /dory-app-dev/);
        assert.ok(labels[locale].create.includes('--locale ' + locale));
        for (const topic of index.topics) {
            const body = readFileSync(join(docs, locale, topic.id + '.md'), 'utf8');
            assert.equal(body.split('\n')[0], '# ' + topic.titles[locale]);
            for (const [, kind, source] of body.matchAll(/```(ts|tsx|json)\n([\s\S]*?)\n```/g)) {
                if (kind === 'json') {
                    const schema = topic.id === 'project.structure' ? projectConfigSchema : projectManifestSchema;
                    const input = schema.parse(JSON.parse(source));
                    if (configs.has(topic.id)) assert.deepEqual(input, configs.get(topic.id));
                    configs.set(topic.id, input);
                } else if (!examples.has(source)) {
                    examples.add(source);
                    const target = topic.id.startsWith('backend.') && topic.id !== 'backend.generated' ? 'backend' : 'frontend';
                    const file = topic.id === 'backend.contracts' ? 'shared/contract.ts' : target + '/' + locale + '-' + topic.id + '.' + kind;
                    writeFileSync(join(dir, file), source);
                }
            }
        }
    }
    assert.ok(examples.size >= 15);
    // Build the actual Zod example with the isolated toolchain. Neither the
    // frontend fixture nor the type assertions import the author's contract.
    const manifest = configs.get('manifest');
    manifest.backend = { methods: { greet: { views: [manifest.workspace.defaultView], permissions: [] } } };
    writeFileSync(join(dir, 'dory.manifest.json'), JSON.stringify(manifest));
    writeFileSync(join(dir, 'dory.config.json'), JSON.stringify(configs.get('project.structure')));
    for (const pkg of ['app-backend', 'app-protocol', 'app-sdk', 'app-ui']) {
        const dest = join(dir, 'node_modules/@getdory', pkg);
        for (const file of ['dist', 'package.json', ...(pkg === 'app-ui' ? ['styles.css'] : [])]) cpSync(join('packages', pkg, file), join(dest, file), { recursive: true });
    }
    cpSync('node_modules/zod', join(dir, 'node_modules/zod'), { recursive: true });
    await generateProject(await readProject(dir));
    const generated = join(dir, '.dory/generated');
    assert.equal(json(join(generated, 'contract.json')).contractVersion, index.contractVersion);
    assert.match(readFileSync(join(generated, 'api.md'), 'utf8'), /## greet/);
    writeFileSync(
        join(dir, 'frontend/typed.ts'),
        `import type { BackendMethods } from '@dory/generated';
import type { DoryApp } from '@getdory/app-sdk';
declare const app:DoryApp<BackendMethods>;
const result: string=await app.backend.invoke('greet',{greeting:'Hello'});
// @ts-expect-error Unknown method
await app.backend.invoke('deleteAll',{});
// @ts-expect-error Wrong input
await app.backend.invoke('greet',{greeting:123});
// @ts-expect-error Unary contracts cannot stream
app.backend.stream('greet',{greeting:'Hello'});
`,
    );
    assert.ok(import.meta.resolve('@getdory/app-ui/styles.css').endsWith('/styles.css'));
    for (const target of ['shared', 'backend', 'frontend']) {
        const browser = target === 'frontend';
        const compilerOptions = {
            strict: true,
            types: browser ? ['vite/client'] : [],
            lib: browser ? ['ES2022', 'DOM', 'DOM.Iterable'] : ['ES2022'],
            skipLibCheck: true,
            noEmit: true,
            jsx: 'react-jsx',
            target: 'ES2022',
            module: 'ESNext',
            moduleResolution: 'Bundler',
            ...(browser && { paths: { '@dory/generated': ['../.dory/generated/backend.d.ts'] } }),
        };
        writeFileSync(join(dir, target, 'tsconfig.json'), JSON.stringify({ compilerOptions }));
        checkTarget(dir, target);
    }
});
