#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { copyFile, cp, mkdir, writeFile } from 'node:fs/promises';
import { basename, resolve, join, relative } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const templates = fileURLToPath(new URL('./templates/', import.meta.url));
const choices = ['event-explorer', 'local-notes', 'blank', 'blank-datasource'];
const help = `npx @getdory/create-app@latest <name> [--template ${choices.join('|')}] [--yes] [--no-install]`;

async function prompt(values, directory) {
    const tty = process.stdin.isTTY && process.stdout.isTTY && !values.yes;
    let template = values.template;
    if (tty) {
        const io = createInterface({ input: process.stdin, output: process.stdout });
        try {
            directory ||= (await io.question('Project name (my-first-app) ')).trim();
            if (!template) {
                console.log('  1. Connection App    Add a tool to an existing connection');
                console.log('  2. Data Source App   Supply a driver and workspace');
                const datasource = (await io.question('App type [1] ')).trim() === '2';
                console.log('  1. ' + (datasource ? 'Local Notes' : 'Event Explorer') + '\n  2. Blank App');
                const blank = (await io.question('Starter [1] ')).trim() === '2';
                template = datasource ? (blank ? 'blank-datasource' : 'local-notes') : blank ? 'blank' : 'event-explorer';
            }
            if (!values['no-install']) values['no-install'] = /^n(o)?$/i.test((await io.question('Install dependencies? [Y/n] ')).trim());
        } finally {
            io.close();
        }
    }
    return { directory: directory || 'my-first-app', template: template || choices[0] };
}

function manifest(slug, template, datasource) {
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
        ui: { root: 'frontend/out', entry: '/' },
        workspace: {
            mode: 'composed',
            defaultView: id,
            views: [{ id, title: id === 'notes' ? 'Notes' : name, path: '/' }, ...(datasource ? [{ id: 'explorer', builtin: 'dory.explorer' }] : [])],
        },
    };
}

function pkg(name) {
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
            test: 'node --test tests/*.test.ts',
        },
        dependencies: {
            '@getdory/app-sdk': '0.4.0',
            '@getdory/app-protocol': '0.3.0',
            '@getdory/app-ui': '0.1.0',
            react: '19.3.1',
            'react-dom': '19.3.1',
        },
        devDependencies: {
            '@getdory/app-kit': '0.1.0',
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
    const { values, positionals } = parseArgs({
        options: {
            template: { type: 'string', short: 't' },
            yes: { type: 'boolean', short: 'y' },
            'no-install': { type: 'boolean' },
            help: { type: 'boolean', short: 'h' },
        },
        allowPositionals: true,
    });
    if (values.help) return console.log(help);
    if (positionals.length > 1) throw new Error(help);
    console.log('Dory App Developer Kit\n');
    const { directory, template } = await prompt(values, positionals[0]);
    if (!choices.includes(template)) throw new Error('Unknown template. ' + help);
    const root = resolve(directory);
    const slug = basename(root).toLowerCase();
    if (!/^[a-z][a-z0-9-]{0,69}$/.test(slug) || slug.endsWith('-') || slug.includes('--')) {
        throw new Error('Use a directory name of up to 70 letters, numbers and single hyphens, starting with a letter.');
    }
    const datasource = template === 'local-notes' || template === 'blank-datasource';
    // Exclusive creation keeps existing projects and symlinks untouched.
    await mkdir(root);
    const write = (name, value) => writeFile(join(root, name), JSON.stringify(value, null, 4) + '\n');
    await cp(join(templates, 'common'), root, { recursive: true });
    await copyFile(join(templates, template.startsWith('blank') ? 'blank.tsx' : template + '.tsx'), join(root, 'src/App.tsx'));
    await copyFile(join(templates, 'ignore'), join(root, '.gitignore'));
    await write('package.json', pkg(slug));
    await write('dory.manifest.json', manifest(slug, template, datasource));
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
    console.log('✓ Created ' + template + ' in ' + root);
    if (!values['no-install']) {
        execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['install', '--no-audit', '--no-fund'], { cwd: root, stdio: 'inherit' });
    }
    const next = relative(process.cwd(), root) || '.';
    console.log('\nNext steps\n  cd ' + JSON.stringify(next) + (values['no-install'] ? '\n  npm install' : '') + '\n  npm run dev\n');
}

create().catch(error => {
    console.error(error.code === 'EEXIST' ? 'That directory already exists. Choose a new directory.' : error.message);
    process.exitCode = 1;
});
