#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { copyFile, cp, mkdir, writeFile } from 'node:fs/promises';
import { basename, resolve, join, relative } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { language, systemLanguage, text, viewTitle } from './i18n.mjs';

const templates = fileURLToPath(new URL('./templates/', import.meta.url));
const choices = ['event-explorer', 'local-notes', 'blank', 'blank-datasource'];
const machine = process.argv.slice(2).includes('--json');
let locale = systemLanguage();
const t = key => text(locale, key);
function help() {
    return [
        t('usage'),
        'npx @getdory/create-app@latest <name> [--template ' + choices.join('|') + '] [--backend] [--yes] [--no-install] [--locale en|zh|ja|es] [--json]',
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
                console.log('  1. ' + t(datasource ? 'notes' : 'events') + '\n  2. ' + t('blank'));
                const blank = (await io.question(t('starter') + ' [1] ')).trim() === '2';
                template = datasource ? (blank ? 'blank-datasource' : 'local-notes') : blank ? 'blank' : 'event-explorer';
            }
            if (!values['no-install']) values['no-install'] = /^(n(o)?|否|不|いいえ)$/i.test((await io.question(t('install') + ' [Y/n] ')).trim());
        } finally {
            io.close();
        }
    }
    return { directory: directory || 'my-first-app', template: template || choices[0] };
}

function backendDefinition(template, page) {
    const backend = { runtime: 'javascript', entry: 'backend/index.js', contract: 'backend/contract.json' };
    const method = (...permissions) => ({ views: [page], permissions });
    if (template === 'event-explorer') {
        const metrics = ['schema.read', 'data.aggregate'];
        return {
            ...backend,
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
            ...backend,
            methods: {
                searchNotes: { ...method('data.scan', 'kv.read'), driverMethods: ['countPinned'] },
                favorite: method('kv.read', 'kv.write'),
            },
        };
    }
    return { ...backend, methods: template === 'blank-datasource' ? { tables: method('catalog.list') } : { greet: method() } };
}

function manifest(slug, template, datasource, backend) {
    const name = slug
        .split('-')
        .map(part => part.charAt(0).toUpperCase() + part.slice(1))
        .join(' ');
    const contributions = datasource
        ? {
              type: 'datasource',
              driver: {
                  id: 'local-' + slug,
                  name,
                  entry: 'driver/index.cjs',
                  fields: [{ key: 'directory', kind: 'directory', required: true }],
                  capabilities: ['catalog.list', 'schema.read', 'data.scan'],
                  methods: ['countPinned'],
              },
          }
        : {
              type: 'connection',
              target: { drivers: ['duckdb', 'clickhouse', 'doris', 'starrocks'] },
              permissions: template === 'blank' ? ['schema.read'] : ['schema.read', 'data.read', 'data.aggregate'],
          };
    const id = template === 'local-notes' ? 'notes' : template === 'event-explorer' ? 'events' : 'home';
    return {
        schemaVersion: 1,
        apiVersion: 1,
        id: 'local.' + slug,
        name,
        version: '0.1.0',
        publisher: 'local',
        ...contributions,
        ...(backend ? { backend: backendDefinition(template, id) } : {}),
        ui: { root: 'frontend/out', entry: '/' },
        workspace: {
            mode: 'composed',
            defaultView: id,
            views: [{ id, ...viewTitle(id), path: '/' }, ...(datasource ? [{ id: 'explorer', builtin: 'dory.explorer' }] : [])],
        },
    };
}

function pkg(name, backend) {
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
            typecheck: 'tsc --noEmit',
            test: 'node --test tests/*.test.ts',
        },
        dependencies: {
            ...(backend ? { '@getdory/app-backend': '0.1.0', zod: '^4.6.7' } : {}),
            '@getdory/app-sdk': '0.6.0',
            '@getdory/app-protocol': '0.5.0',
            '@getdory/app-ui': '0.3.0',
            react: '19.3.1',
            'react-dom': '19.3.1',
        },
        devDependencies: {
            '@getdory/app-kit': '0.3.0',
            '@types/node': '^24',
            '@types/react': '19.3.3',
            '@types/react-dom': '19.3.0',
            '@vitejs/plugin-react': '6.3.1',
            typescript: '6.0.2',
            vite: '8.4.4',
        },
    };
}

async function create() {
    const options = {
        backend: { type: 'boolean' },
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
    const datasource = template === 'local-notes' || template === 'blank-datasource';
    // Exclusive creation keeps existing projects and symlinks untouched.
    await mkdir(root);
    const write = (name, value) => writeFile(join(root, name), JSON.stringify(value, null, 4) + '\n');
    await cp(join(templates, 'common'), root, { recursive: true });
    if (values.backend) {
        await cp(join(templates, 'backend', template), root, { recursive: true });
        if (template === 'event-explorer') await copyFile(join(templates, 'event-explorer.tsx'), join(root, 'src/Explorer.tsx'));
        await copyFile(join(templates, 'backend.test.ts'), join(root, 'tests/backend.test.ts'));
        log('✓ ' + t('backend'));
    } else await copyFile(join(templates, template.startsWith('blank') ? 'blank.tsx' : template + '.tsx'), join(root, 'src/App.tsx'));
    await copyFile(join(templates, 'ignore'), join(root, '.gitignore'));
    await write('package.json', pkg(slug, values.backend));
    await write('dory.manifest.json', manifest(slug, template, datasource, values.backend));
    if (datasource) {
        await cp(join(templates, 'driver'), join(root, 'driver'), { recursive: true });
        await write('driver/package.json', { name: slug + '-driver', private: true, type: 'module' });
        await mkdir(join(root, '.github/workflows'), { recursive: true });
        await copyFile(join(templates, 'build.yml'), join(root, '.github/workflows/build.yml'));
        await copyFile(join(templates, 'driver.test.ts'), join(root, 'tests/driver.test.ts'));
        await mkdir(join(root, 'fixtures'));
        await write(
            'fixtures/notes.json',
            Array.from({ length: 123 }, (_, i) => ({
                id: i + 1,
                title: ['Triage overnight alerts', 'Review daily report', 'Compare request latency', 'Update runbook'][i % 4] + ' · ' + (i + 1),
                owner: ['Noor', 'Alex', 'Sam'][i % 3],
                pinned: i % 7 === 0,
            })),
        );
    }
    log('✓ ' + t('created') + ' · ' + template + ' · ' + root);
    const installed = !values['no-install'];
    if (installed) {
        try {
            execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['install', '--no-audit', '--no-fund'], { cwd: root, stdio: machine ? 'ignore' : 'inherit' });
        } catch (error) {
            fail('INSTALL_FAILED', error);
        }
    }
    const next = relative(process.cwd(), root) || '.';
    const steps = [...(installed ? [] : ['npm install']), 'npm run dev -- --locale ' + locale];
    log('\n' + t('next') + '\n  cd ' + JSON.stringify(next) + '\n  ' + steps.join('\n  ') + '\n');
    result({ root, template, backend: Boolean(values.backend), installed, steps });
}

create().catch(error => {
    const code =
        error.code === 'EEXIST'
            ? 'DIRECTORY_EXISTS'
            : error.code?.startsWith('ERR_PARSE_ARGS')
              ? 'INVALID_ARGUMENTS'
              : ['INVALID_LOCALE', 'INVALID_TEMPLATE', 'INVALID_ARGUMENTS', 'INVALID_NAME', 'INSTALL_FAILED'].includes(error.code)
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
