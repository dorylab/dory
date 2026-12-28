import { realpath } from 'node:fs/promises';
import { readProject, checkProject, generateProject } from './project.mjs';
import { parseArgs } from 'node:util';
import { KitError, issue, language, systemLanguage, text } from './i18n.mjs';

const options = {
    language: { type: 'string' },
    'no-install': { type: 'boolean' },
    help: { type: 'boolean', short: 'h' },
    json: { type: 'boolean' },
    locale: { type: 'string' },
    search: { type: 'string' },
    desktop: { type: 'boolean' },
    browser: { type: 'boolean' },
    channel: { type: 'string' },
    'remote-config': { type: 'string' },
    directory: { type: 'string' },
    target: { type: 'string' },
    output: { type: 'string' },
    identity: { type: 'string' },
    version: { type: 'string' },
};

const commandOptions = {
    add: ['no-install', 'language'],
    generate: [],
    typecheck: [],
    dev: ['browser', 'desktop', 'channel', 'directory', 'remote-config'],
    preview: ['remote-config'],
    doctor: ['channel'],
    docs: ['search'],
    check: ['version'],
    build: ['target', 'version', 'identity'],
    package: ['target', 'output', 'version', 'identity'],
};

function usage(t) {
    return [
        t('usage'),
        '  dory-app dev [--browser | --desktop] [--channel stable|beta] [--directory PATH | --remote-config FILE]',
        '  dory-app preview [--remote-config FILE]',
        '  dory-app doctor | generate | typecheck | check',
        '  dory-app add backend --language typescript [--no-install]',
        '  dory-app docs [<id> | --search <text>]',
        '  dory-app build [--target desktop|web]',
        '  dory-app package [--identity ID] [--output DIR] [--target all|desktop|web] [--version VERSION]',
        t('options'),
    ].join('\n');
}

const redact = value =>
    value
        .replace(/\w+:\/\/[^/\s]*@/gi, '[redacted]@')
        .replace(/((?:session|token|secret|password|api[_-]?key|authorization)[\s"']*[:=][\s"']*)(?:Bearer\s+)?[^\s"'&]+/gi, '$1[redacted]')
        .slice(0, 8192);

export async function run(write) {
    let command = 'dory-app';
    let locale = systemLanguage();
    const t = key => text(locale, key);
    const log = (...args) => {
        if (!write) console.log(...args);
    };
    const emit = (event, data, error) => write?.({ schemaVersion: 1, command, event, data: { locale, ...data }, error });
    function report(error, fallback = 'COMMAND_FAILED', recoverable = false) {
        const code =
            error instanceof KitError ? error.code : error.code?.startsWith?.('ERR_PARSE_ARGS') ? 'INVALID_ARGUMENTS' : error.name === 'ZodError' ? 'INVALID_MANIFEST' : fallback;
        const diagnostic = error instanceof KitError ? error.cause : error;
        const problems = diagnostic?.issues?.map(({ path, code }) => ({ path, code }));
        const message = [t(code), error instanceof KitError && error.detail ? redact(error.detail) : undefined].filter(Boolean).join(' ');
        if (write) emit('error', { recoverable }, { code, message, problems });
        else {
            console.error('Dory App Kit · ' + message);
            if (diagnostic?.message) console.error(redact(diagnostic.message));
        }
        return diagnostic?.message && !write ? message + '\n' + redact(diagnostic.message) : message;
    }

    try {
        const {
            values,
            positionals: [name, ...rest],
        } = parseArgs({ allowPositionals: true, options, strict: false });
        if (Object.hasOwn(commandOptions, name)) command = name;
        if (typeof values.locale === 'string') {
            const selected = language(values.locale);
            if (!selected) throw issue('INVALID_LOCALE');
            locale = selected;
        }
        // Resolve language and command before reporting even malformed flags.
        if (Object.entries(values).some(([key, value]) => typeof value !== options[key]?.type)) throw issue('INVALID_ARGUMENTS');
        if (values.help || (!name && Object.keys(values).every(key => ['locale', 'json'].includes(key)))) {
            log(usage(t));
            return emit('result', { help: usage(t) });
        }
        if (!Object.hasOwn(commandOptions, name)) throw issue('INVALID_ARGUMENTS');
        const allowed = ['locale', 'json', ...commandOptions[command]];
        const channel = values.channel ?? 'stable';
        if (
            Object.keys(values).some(key => !allowed.includes(key)) ||
            rest.length > Number(command === 'docs' || command === 'add') ||
            (command === 'add' && rest[0] !== 'backend') ||
            !['stable', 'beta'].includes(channel) ||
            (values.browser && values.desktop)
        ) {
            throw issue('INVALID_ARGUMENTS');
        }
        if (values.target !== undefined && !['desktop', 'web', ...(command === 'package' ? ['all'] : [])].includes(values.target)) throw issue('INVALID_TARGET');
        if (Number(process.versions.node.split('.')[0]) < 24) throw issue('UNSUPPORTED_NODE');
        const output = { emit, log, report, locale, t };
        if (command === 'docs') {
            const { docs } = await import('./docs.mjs');
            return emit('result', await docs({ ...output, topic: rest[0], search: values.search }));
        }
        const root = await realpath(process.cwd());
        const readManifest = async () => (await readProject(root)).manifest;
        const project = await readProject(root);
        const { manifest, toolchain } = project;
        const identity = {
            appId: manifest.id,
            type: manifest.type,
            apiVersion: manifest.apiVersion,
            minHostVersion: manifest.minHostVersion,
            toolchain: toolchain?.language,
            runtime: manifest.backend?.runtime,
            abiVersion: manifest.backend?.abiVersion,
            contract: toolchain ? 1 : undefined,
        };
        log('✓ ' + manifest.name + ' · ' + manifest.type + ' · Dory App API v' + manifest.apiVersion + (manifest.minHostVersion ? ' · Dory ≥ ' + manifest.minHostVersion : ''));
        if (command === 'generate' || command === 'typecheck') {
            let generated;
            if (command === 'generate') generated = await generateProject(project);
            else {
                const { compileBackend } = await import('./backend.mjs');
                await checkProject(root, manifest, await compileBackend(root, manifest));
            }
            log('✓ ' + t(command));
            return emit('result', { ...identity, generated });
        }
        if (command === 'add') {
            const { addBackend } = await import('./add.mjs');
            const added = await addBackend(root, values['no-install'], values.language);
            log('✓ ' + t('backendAdded'));
            return emit('result', { ...identity, ...added });
        }
        if (command === 'dev' || command === 'preview' || command === 'doctor') {
            const { start, doctor } = await import('./dev.mjs');
            const scheme = process.env.DORY_DEV_SCHEME || (channel === 'beta' ? 'dory-beta' : 'dory');
            if (command === 'doctor') return emit('result', { ...identity, ...(await doctor({ root, channel, manifest, output })) });
            const browser = values.browser || command === 'preview';
            const remote = manifest.type === 'datasource' && manifest.driver.fields[0].kind === 'remote';
            const remoteConfig = values['remote-config'];
            if (remoteConfig !== undefined && (!remoteConfig || !remote || values.directory)) throw issue('INVALID_ARGUMENTS');
            if (manifest.type === 'datasource' && manifest.driver.fields[0].kind !== 'directory' && values.directory) throw issue('INVALID_ARGUMENTS');
            if (values.directory !== undefined && (!values.directory || manifest.type !== 'datasource' || browser || process.platform !== 'darwin' || process.arch !== 'arm64'))
                throw issue('INVALID_DIRECTORY');
            return await start({
                root,
                readManifest,
                manifest,
                browser,
                desktop: values.desktop || !!values.directory,
                directory: values.directory,
                remoteConfig,
                scheme,
                channel,
                output,
            });
        }
        const { check, build, pack } = await import('../release.mjs');
        const result = await { check, build, package: pack }[command]({
            root,
            manifest,
            target: values.target,
            identity: values.identity,
            output: values.output,
            version: values.version,
        });
        log('✓ ' + t('check') + (manifest.type === 'datasource' ? ' · ' + t('handshake') : ''));
        if (command === 'build') log('✓ ' + t('build'), result.outputs.join(', '));
        if (command === 'package') log('✓ ' + t('package'), result.output);
        if (manifest.backend) log('✓ ' + t('backendReady'));
        emit('result', {
            ...identity,
            ...(manifest.backend ? { backend: Object.keys(manifest.backend.methods) } : {}),
            version: values.version ?? manifest.version,
            ...(command === 'check' ? {} : result),
        });
    } catch (error) {
        report(error, ['build', 'package', 'dev', 'preview'].includes(command) ? 'BUILD_FAILED' : 'COMMAND_FAILED');
        process.exitCode = 1;
    }
}

if (import.meta.main)
    await run(event => {
        if (process.connected) process.send(event);
    });
