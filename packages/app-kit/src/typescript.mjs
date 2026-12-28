import { isBuiltin } from 'node:module';
import { join, relative, resolve } from 'node:path';
import ts from 'typescript';
import { issue } from './i18n.mjs';

const tsHost = { getCanonicalFileName: name => name, getCurrentDirectory: () => process.cwd(), getNewLine: () => '\n' };
export function checkTarget(root, target, generated, cache) {
    const path = join(root, target.endsWith('.json') ? target : target + '/tsconfig.json');
    const fail = errors => {
        throw issue('TYPECHECK_FAILED', ts.formatDiagnostics(errors, tsHost));
    };
    const config = ts.getParsedCommandLineOfConfigFile(path, { noEmit: true }, { ...ts.sys, onUnRecoverableConfigFileDiagnostic: e => fail([e]) });
    if (!config || config.errors.length) fail(config?.errors ?? []);
    const { options, fileNames } = config;
    const guest = target === 'backend' || target === 'shared';
    const browser = target === 'frontend';
    const isolated = guest || browser || target === 'driver';
    if (!options.strict || (guest && (options.types?.length !== 0 || options.lib?.some(name => !/^lib\.es[\w.]*\.d\.ts$/.test(name)))))
        throw issue('TYPECHECK_FAILED', target + ' · invalid TypeScript environment');
    const host = ts.createCompilerHost(options, true);
    const dts = join(root, '.dory/generated/backend.d.ts');
    if (generated) {
        const { readFile, fileExists, directoryExists } = host;
        host.fileExists = file => file === dts || fileExists(file);
        host.readFile = file => (file === dts ? generated : readFile(file));
        host.directoryExists = dir => dts.startsWith(dir + '/') || directoryExists(dir);
        const get = host.getSourceFile.bind(host);
        host.getSourceFile = (file, version, ...args) => (file === dts ? ts.createSourceFile(file, generated, version) : get(file, version, ...args));
    }
    // Only the dev server holds a cache. Reuse parsed sources, including
    // dependency .d.ts files, after comparing their exact compiler input.
    const key = cache && JSON.stringify([path, options]);
    const previous = cache?.get(target);
    const oldProgram = previous?.key === key ? previous?.program : undefined;
    if (oldProgram) {
        const get = host.getSourceFile.bind(host);
        host.getSourceFile = (file, version, onError, force) => {
            const prior = !force && oldProgram.getSourceFile(file);
            if (prior && host.readFile(file) === prior.text) return prior;
            return get(file, version, onError, force);
        };
    }
    const program = ts.createProgram(fileNames, options, host, oldProgram);
    cache?.set(target, { key, program });
    const driverManifest = name => target === 'driver' && name === 'dory.manifest.json';
    if (isolated) {
        for (const file of program.getSourceFiles()) {
            if (program.isSourceFileDefaultLibrary(file)) continue;
            const name = relative(root, ts.sys.realpath(file.fileName)).replaceAll('\\', '/');
            if (guest && (/\/@types\/node\//.test('/' + name) || /\/lib\.(dom|webworker)/.test('/' + name))) throw issue('BACKEND_IMPORT', name);
            if (name.includes('node_modules/') || driverManifest(name)) continue;
            const shared = name.startsWith('shared/');
            if ((!name.startsWith(target + '/') && !shared && !(browser && resolve(file.fileName) === dts)) || (browser && /^shared\/contract\./.test(name)))
                throw issue('PRIVATE_IMPORT', name);
            for (const { text } of file.imports ?? []) {
                const spec = text.split('?')[0];
                if ((target !== 'driver' && isBuiltin(spec)) || ((guest || shared) && /^@getdory\/app-(sdk|ui|kit)(\/|$)/.test(spec)))
                    throw issue(guest ? 'BACKEND_IMPORT' : 'PRIVATE_IMPORT', spec);
                if (spec.startsWith('.')) {
                    const name = relative(root, resolve(file.fileName, '..', spec)).replaceAll('\\', '/');
                    if (!name.startsWith(target + '/') && !name.startsWith('shared/') && !driverManifest(name)) throw issue('PRIVATE_IMPORT', name);
                }
            }
        }
    }
    const errors = ts.getPreEmitDiagnostics(program);
    if (errors.length) fail(errors.slice(0, 25));
}
