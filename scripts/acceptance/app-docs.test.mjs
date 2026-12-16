import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { manifestSchema, APP_API_VERSION } from '@getdory/app-protocol';

import { syncDocs } from '../sync-app-docs.mjs';

const docs = 'packages/app-kit/docs';
const json = file => JSON.parse(readFileSync(file, 'utf8'));

test('localized reference snapshots match API, SDK, menus, tasks and typed examples', t => {
    syncDocs({ check: true });
    const index = json(join(docs, 'index.json'));
    assert.equal(index.apiVersion, APP_API_VERSION);
    assert.equal(index.sdkVersion, json('packages/app-sdk/package.json').version);
    const labels = json('apps/web/components/app-development/guide.json');
    const en = Object.keys(json('packages/i18n/src/locales/en.json').AppDevelopment).sort();
    mkdirSync('.tmp', { recursive: true });
    const dir = mkdtempSync('.tmp/app-documentation-');
    t.after(() => rmSync(dir, { force: true, recursive: true }));
    const examples = new Set();
    for (const locale of ['en', 'zh', 'ja', 'es']) {
        assert.deepEqual(Object.keys(json('packages/i18n/src/locales/' + locale + '.json').AppDevelopment).sort(), en);
        assert.match(labels[locale].task, /dory-app-dev/);
        assert.ok(labels[locale].create.includes('--locale ' + locale));
        for (const topic of index.topics) {
            const body = readFileSync(join(docs, locale, topic.id + '.md'), 'utf8');
            assert.equal(body.split('\n')[0], '# ' + topic.titles[locale]);
            for (const [, kind, source] of body.matchAll(/```(ts|tsx|json)\n([\s\S]*?)\n```/g)) {
                if (kind === 'json') {
                    manifestSchema.parse(JSON.parse(source));
                } else if (!examples.has(source)) {
                    examples.add(source);
                    writeFileSync(join(dir, locale + '-' + topic.id + '.' + kind), source);
                }
            }
        }
    }
    assert.ok(examples.size >= 9);
    assert.ok(import.meta.resolve('@getdory/app-ui/styles.css').endsWith('/styles.css'));
    writeFileSync(
        join(dir, 'tsconfig.json'),
        JSON.stringify({
            compilerOptions: {
                strict: true,
                types: ['vite/client'],
                skipLibCheck: true,
                noEmit: true,
                jsx: 'react-jsx',
                target: 'ES2022',
                module: 'ESNext',
                moduleResolution: 'Bundler',
            },
        }),
    );
    execFileSync(process.execPath, ['node_modules/typescript/bin/tsc', '-p', dir], { stdio: 'inherit' });
});
