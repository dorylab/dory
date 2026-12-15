#!/usr/bin/env node
import { readFile, realpath } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { APP_API_VERSION, manifestSchema } from '@getdory/app-protocol';

const commands = ['dev', 'preview', 'doctor', 'check', 'build', 'package'];
const help = [
    'Usage: dory-app dev [--browser | --desktop] [--channel stable|beta] [--directory PATH]',
    '       dory-app preview | doctor | check',
    '       dory-app build [--target desktop|web]',
    '       dory-app package [--output DIR] [--target all|desktop|web] [--version VERSION]',
].join('\n');

async function main() {
    const {
        values,
        positionals: [command, ...rest],
    } = parseArgs({
        allowPositionals: true,
        options: {
            help: { type: 'boolean', short: 'h' },
            desktop: { type: 'boolean' },
            browser: { type: 'boolean' },
            channel: { type: 'string', default: 'stable' },
            directory: { type: 'string' },
            target: { type: 'string' },
            output: { type: 'string' },
            version: { type: 'string' },
        },
    });
    if (values.help || !command) return console.log(help);
    if (!commands.includes(command) || rest.length || !['stable', 'beta'].includes(values.channel) || (values.browser && values.desktop)) throw Error(help);
    if (command !== 'dev' && (values.browser || values.desktop || values.directory !== undefined)) throw Error(help);
    if ((values.target && !['build', 'package'].includes(command)) || (values.output && command !== 'package')) throw Error(help);
    if (Number(process.versions.node.split('.')[0]) < 24) throw Error('Dory App Kit requires Node.js 24 or newer.');
    const root = await realpath(process.cwd());
    const readManifest = async () => manifestSchema.parse(JSON.parse(await readFile(root + '/dory.manifest.json', 'utf8')));
    const manifest = await readManifest();
    console.log('✓ ' + manifest.name + ' · ' + manifest.type + ' · Dory App API v' + APP_API_VERSION);
    if (command === 'dev' || command === 'preview' || command === 'doctor') {
        const { start, doctor } = await import('./dev.mjs');
        const channel = values.channel;
        const scheme = process.env.DORY_DEV_SCHEME || (channel === 'beta' ? 'dory-beta' : 'dory');
        if (command === 'doctor') return doctor({ root, channel, manifest });
        const browser = values.browser || command === 'preview';
        if (values.directory !== undefined && (!values.directory || manifest.type !== 'datasource' || browser || process.platform !== 'darwin' || process.arch !== 'arm64'))
            throw Error('--directory is only available for data source apps in Desktop.');
        return start({ root, scheme, channel, readManifest, manifest, browser, desktop: values.desktop || !!values.directory, directory: values.directory });
    }
    const { check, build, pack } = await import('../release.mjs');
    await { check, build, package: pack }[command]({ root, manifest, target: values.target, output: values.output, version: values.version });
}

main().catch(error => {
    console.error('Dory App Kit: ' + error.message);
    process.exitCode = 1;
});
