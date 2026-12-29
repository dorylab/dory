#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { copyFile, cp, mkdir, writeFile } from 'node:fs/promises';
import { basename, resolve, join, relative, sep } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { language, systemLanguage, text, viewTitle } from './i18n.mjs';
import orders from './templates/orders-example.json' with { type: 'json' };

const templates = fileURLToPath(new URL('./templates/', import.meta.url));
const drivers = ['remote-driver', 'directory-driver', 'orders-example'];
const choices = ['event-explorer', 'local-notes', 'blank', 'blank-datasource', ...drivers];
const machine = process.argv.slice(2).includes('--json');
let locale = systemLanguage();
const t = key => text(locale, key);
function help() {
    return [
        t('usage'),
        'npx @getdory/create-app@latest <name> [--template ' + choices.join('|') + '] [--backend typescript] [--yes] [--no-install] [--locale en|zh|ja|es] [--json]',
        t('options'),
    ].join('\n');
}

const log = (...args) => {
    if (!machine) console.log(...args);
};

function result(data, error) {
    if (machine) console.log(JSON.stringify({ schemaVersion: 1, command: 'create', event: error ? 'error' : 'result', data: { locale, ...data }, error }));
}

function fail(code, cause) {
    throw Object.assign(new Error(t(code), { cause }), { code });
}

async function prompt(values, directory) {
    const tty = process.stdin.isTTY && process.stdout.isTTY && !values.yes && !machine;
    let template = values.template;
    if (tty) {
        const io = createInterface({ input: process.stdin, output: process.stdout });
        try {
            directory ||= (await io.question(t('name') + ' (my-first-app) ')).trim();
            if (!template) {
                console.log('  1. ' + t('connection'));
                console.log('  2. ' + t('datasource'));
                const datasource = (await io.question(t('type') + ' [1] ')).trim() === '2';
                const starters = datasource ? [...drivers, 'local-notes', 'blank-datasource'] : ['event-explorer', 'blank'];
                const labels = datasource ? ['remoteDriver', 'directoryDriver', 'ordersExample', 'notes', 'blank'] : ['events', 'blank'];
                labels.forEach((label, index) => console.log('  ' + (index + 1) + '. ' + t(label)));
                const choice = (await io.question(t('starter') + ' [1] ')).trim() || '1';
                template = starters[Number(choice) - 1];
                if (!template) fail('INVALID_TEMPLATE');
            }
            if (!drivers.includes(template) && !values.backend && /^(y(es)?|是|はい|s[ií])$/i.test((await io.question(t('backend') + '? [y/N] ')).trim()))
                values.backend = 'typescript';
            if (!values['no-install']) values['no-install'] = /^(n(o)?|否|不|いいえ)$/i.test((await io.question(t('install') + ' [Y/n] ')).trim());
        } finally {
            io.close();
        }
    }
    return { directory: directory || 'my-first-app', template: template || choices[0] };
}

function backendDefinition(template, page) {
    const method = (...permissions) => ({ views: [page], permissions });
    if (template === 'event-explorer') {
        const metrics = ['schema.read', 'data.aggregate'];
        return {
            methods: {
                countEvents: method(...metrics),
                summarizeEvents: { ...method(...metrics, 'http.request', 'data.export'), services: ['model'] },
            },
            services: {
                model: { title: 'Activity summary', operations: { generate: { method: 'POST', path: '/v1/summary', stream: true } }, authentication: 'bearer' },
            },
        };
    }
    if (template === 'local-notes') {
        return {
            methods: {
                searchNotes: { ...method('data.scan', 'kv.read'), driverMethods: ['countPinned'] },
                favorite: method('kv.read', 'kv.write'),
            },
        };
    }
    return { methods: template === 'blank-datasource' ? { tables: method('catalog.list') } : { greet: method() } };
}

function manifest(slug, template, datasource, backend) {
    const name = slug
        .split('-')
        .map(part => part.charAt(0).toUpperCase() + part.slice(1))
        .join(' ');
    const explorer = drivers.includes(template);
    const remote = template === 'remote-driver' || template === 'orders-example';
    const contributions = datasource
        ? {
              type: 'datasource',
              driver: {
                  id: 'local-' + slug,
                  name,
                  entry: 'driver/index.cjs',
                  fields: remote
                      ? [{ key: 'endpoint', kind: 'text', required: true, label: 'Endpoint URL', labelI18n: { zh: '服务地址', ja: '接続先 URL', es: 'URL del servicio' } }]
                      : [{ key: 'directory', kind: 'directory', required: true }],
                  ...(remote ? { httpEndpoint: 'endpoint' } : {}),
                  capabilities: ['catalog.list', 'schema.read', 'data.scan', ...(explorer ? ['data.query', 'data.insert'] : [])],
                  methods: explorer ? [] : ['countPinned'],
                  ...(template === 'orders-example' && { ...orders, methods: orders.reads.map(read => read.method) }),
              },
          }
        : {
              type: 'connection',
              target: { drivers: ['duckdb', 'clickhouse', 'doris', 'starrocks'] },
              permissions: template === 'blank' ? ['schema.read'] : ['schema.read', 'data.read', 'data.aggregate'],
          };
    const id = template === 'local-notes' ? 'notes' : template === 'event-explorer' ? 'events' : 'home';
    return {
        schemaVersion: 2,
        apiVersion: remote ? 2 : 1,
        ...(explorer ? { minHostVersion: template === 'orders-example' ? '0.45.0' : '0.44.0' } : {}),
        id: 'local.' + slug,
        name,
        version: '0.1.0',
        publisher: 'local',
        ...contributions,
        ...(backend ? { backend: backendDefinition(template, id) } : {}),
        ui: { root: 'frontend/out', entry: '/' },
        workspace: {
            mode: 'composed',
            defaultView: explorer ? 'explorer' : id,
            views: [...(explorer ? [] : [{ id, ...viewTitle(id), path: '/' }]), ...(datasource ? [{ id: 'explorer', builtin: 'dory.explorer' }] : [])],
        },
    };
}

function pkg(name, backend, explorer) {
    return {
        name,
        private: true,
        type: 'module',
        version: '0.1.0',
        engines: { node: '>=24' },
        scripts: {
            dev: 'dory-app dev',
            preview: 'dory-app preview',
            check: 'dory-app check',
            build: 'dory-app build',
            package: 'dory-app package',
            doctor: 'dory-app doctor',
            docs: 'dory-app docs',
            generate: 'dory-app generate',
            typecheck: 'dory-app typecheck',
            lint: 'eslint . --max-warnings 0',
            format: 'prettier --write "**/*.{ts,tsx,mjs,css,html,md}"',
            'format:check': 'prettier --check "**/*.{ts,tsx,mjs,css,html,md}"',
            pretest: 'npm run generate',
            ...(explorer
                ? { test: 'node --test tests/driver/*.test.ts' }
                : {
                      test: 'vitest run',
                      'pretest:ui': 'npm run generate',
                      'test:ui': 'vitest run --project frontend',
                      'test:e2e': 'playwright test',
                  }),
        },
        dependencies: {
            '@getdory/app-protocol': '1.2.0',
            ...(backend || explorer ? { zod: '^4.6.7' } : {}),
            ...(backend ? { '@getdory/app-backend': '1.2.0' } : {}),
            ...(explorer
                ? {}
                : {
                      '@getdory/app-sdk': '1.2.0',
                      '@getdory/app-ui': '1.2.0',
                      '@tanstack/react-query': '^5.108.4',
                      react: '19.3.1',
                      'react-dom': '19.3.1',
                  }),
        },
        devDependencies: {
            '@getdory/app-kit': '1.2.0',
            '@types/node': '^24',
            eslint: '^10.0.0',
            'typescript-eslint': '^8.76.0',
            prettier: '3.8.1',
            typescript: '6.0.2',
            ...(explorer
                ? {}
                : {
                      '@playwright/test': '1.59.1',
                      '@testing-library/dom': '^10.4.1',
                      '@testing-library/react': '^16.3.0',
                      '@testing-library/user-event': '^14.6.1',
                      vitest: '^4.1.0',
                      jsdom: '^29.0.0',
                      '@types/react': '19.3.3',
                      '@types/react-dom': '19.3.0',
                      '@vitejs/plugin-react': '6.3.1',
                      vite: '8.4.4',
                  }),
        },
    };
}

async function create() {
    const options = {
        backend: { type: 'string' },
        template: { type: 'string', short: 't' },
        locale: { type: 'string' },
        json: { type: 'boolean' },
        yes: { type: 'boolean', short: 'y' },
        'no-install': { type: 'boolean' },
        help: { type: 'boolean', short: 'h' },
    };
    const { values, positionals } = parseArgs({ options, allowPositionals: true, strict: false });
    if (typeof values.locale === 'string') {
        const selected = language(values.locale);
        if (!selected) fail('INVALID_LOCALE');
        locale = selected;
    }
    if (values.backend !== undefined && values.backend !== 'typescript') fail('UNSUPPORTED_BACKEND_LANGUAGE');
    if (Object.entries(values).some(([key, value]) => typeof value !== options[key]?.type)) fail('INVALID_ARGUMENTS');
    if (values.help) {
        log(help());
        return result({ help: help() });
    }
    if (positionals.length > 1) fail('INVALID_ARGUMENTS');
    log('Dory App Developer Kit\n');
    const { directory, template } = await prompt(values, positionals[0]);
    if (!choices.includes(template)) fail('INVALID_TEMPLATE');
    const root = resolve(directory);
    const slug = basename(root).toLowerCase();
    if (!/^[a-z][a-z0-9-]{0,69}$/.test(slug) || slug.endsWith('-') || slug.includes('--')) {
        fail('INVALID_NAME');
    }
    const explorer = drivers.includes(template);
    if (explorer && values.backend) fail('DRIVER_BACKEND');
    const datasource = explorer || template === 'local-notes' || template === 'blank-datasource';
    // Exclusive creation keeps existing projects and symlinks untouched.
    await mkdir(root);
    const write = (name, value) => writeFile(join(root, name), JSON.stringify(value, null, 4) + '\n');
    const common = join(templates, 'common');
    const shared = ['.vscode', '.prettierrc.json', '.prettierignore', 'tsconfig.base.json', 'assets', 'scripts', 'eslint.config.mjs', 'CLAUDE.md'];
    await cp(common, root, { recursive: true, filter: path => !explorer || path === common || shared.includes(relative(common, path).split(sep)[0]) });
    const copy = async (from, to) => {
        const file = join(root, to);
        await mkdir(resolve(file, '..'), { recursive: true });
        await copyFile(join(templates, from), file);
    };
    const development = { data: 'fixtures/data', services: 'fixtures/services' };
    const config = explorer ? { development } : { frontend: { toolchain: 'vite', root: 'frontend' }, development };
    const targets = explorer ? ['tests/tsconfig.json'] : ['frontend', 'tsconfig.tooling.json', 'tests/frontend', 'tests/tsconfig.json'];
    const starter = template.startsWith('blank') ? 'blank' : template;
    if (!explorer) await copy('ui/' + starter + '.test.tsx', 'tests/frontend/App.test.tsx');
    if (explorer) {
        if (template !== 'orders-example') await cp(join(templates, 'explorer'), root, { recursive: true });
        await cp(join(templates, template), root, { recursive: true });
        await copy('common/tests/tsconfig.json', 'tests/tsconfig.json');
        await copy('driver/tsconfig.json', 'driver/tsconfig.json');
    } else if (values.backend) {
        config.backend = { language: values.backend, entry: 'backend/src/index.ts', contract: 'shared/contract.ts' };
        targets.push('backend', 'shared');
        await cp(join(templates, 'backend', template), root, { recursive: true });
        if (template === 'event-explorer') await copy('event-explorer.tsx', 'frontend/src/Explorer.tsx');
        await copy('backend.test.ts', 'tests/backend/runtime.test.ts');
        await copy('backend.tsconfig.json', 'backend/tsconfig.json');
        await copy('shared.tsconfig.json', 'shared/tsconfig.json');
        log('✓ ' + t('backend'));
    } else await copy(starter + '.tsx', 'frontend/src/App.tsx');
    await copy('ignore', '.gitignore');
    await copy('ci.yml', '.github/workflows/ci.yml');
    const project = pkg(slug, values.backend, explorer);
    // The portable launcher verifies these archives before starting the CLI.
    // Pin local copies so that npm ci still works after the loopback registry exits.
    const kit = process.env.DORY_PORTABLE_APP_KIT;
    if (kit) {
        await mkdir(join(root, 'vendor'));
        for (const group of [project.dependencies, project.devDependencies]) {
            for (const [name, version] of Object.entries(group)) {
                if (!name.startsWith('@getdory/')) continue;
                const file = name.slice(1).replace('/', '-') + '-' + version + '.tgz';
                await copyFile(join(kit, file), join(root, 'vendor', file));
                group[name] = 'file:vendor/' + file;
            }
        }
    }
    await write('package.json', project);
    await write('dory.manifest.json', manifest(slug, template, datasource, values.backend));
    await write('dory.config.json', config);
    for (const dir of Object.values(development)) await mkdir(join(root, dir), { recursive: true });
    if (datasource) {
        targets.push('driver');
        if (!explorer) await cp(join(templates, 'driver'), join(root, 'driver'), { recursive: true });
        const driver = { name: slug + '-driver', version: '0.1.0', private: true, type: 'module' };
        await write('driver/package.json', driver);
        await write('driver/package-lock.json', {
            name: driver.name,
            version: driver.version,
            lockfileVersion: 3,
            requires: true,
            packages: { '': { name: driver.name, version: driver.version } },
        });
    }
    if (datasource && !explorer) {
        await copy('driver.test.ts', 'tests/driver/driver.test.ts');
        await write(
            'fixtures/data/notes.json',
            Array.from({ length: 123 }, (_, i) => ({
                id: i + 1,
                title: ['Triage overnight alerts', 'Review daily report', 'Compare request latency', 'Update runbook'][i % 4] + ' · ' + (i + 1),
                owner: ['Noor', 'Alex', 'Sam'][i % 3],
                pinned: i % 7 === 0,
            })),
        );
    }
    await write('tsconfig.json', { files: [], references: targets.map(path => ({ path })) });
    log('✓ ' + t('created') + ' · ' + template + ' · ' + root);
    const installed = !values['no-install'];
    if (installed) {
        try {
            const npm = (...args) => execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', args, { cwd: root, stdio: machine ? 'ignore' : 'inherit' });
            npm('install', '--no-audit', '--no-fund');
            npm('run', 'generate', '--', '--locale', locale);
        } catch (error) {
            fail('INSTALL_FAILED', error);
        }
    }
    const next = relative(process.cwd(), root) || '.';
    const steps = [...(installed ? [] : ['npm install', 'npm run generate']), 'npm run dev -- --locale ' + locale];
    log('\n' + t('next') + '\n  cd ' + JSON.stringify(next) + '\n  ' + steps.join('\n  ') + '\n');
    result({ root, template, backend: Boolean(values.backend), toolchain: values.backend, installed, steps });
}

create().catch(error => {
    const code =
        error.code === 'EEXIST'
            ? 'DIRECTORY_EXISTS'
            : error.code?.startsWith('ERR_PARSE_ARGS')
              ? 'INVALID_ARGUMENTS'
              : ['DRIVER_BACKEND', 'UNSUPPORTED_BACKEND_LANGUAGE', 'INVALID_LOCALE', 'INVALID_TEMPLATE', 'INVALID_ARGUMENTS', 'INVALID_NAME', 'INSTALL_FAILED'].includes(error.code)
                ? error.code
                : 'CREATE_FAILED';
    const message = t(code);
    if (machine) result({}, { code, message });
    else {
        console.error(message);
        if (code === 'INVALID_ARGUMENTS' || code === 'INVALID_TEMPLATE') console.error(help());
        if (code === 'CREATE_FAILED') console.error(error.message);
    }
    process.exitCode = 1;
});
