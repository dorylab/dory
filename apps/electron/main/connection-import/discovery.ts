import { execFile } from 'node:child_process';
import { lstat, readFile, readdir } from 'node:fs/promises';
import { join, dirname, basename } from 'node:path';
import { promisify } from 'node:util';
import type { CandidatePreview, ImportSource, SourceSummary } from '@dory/shared/types/connection-import';
import { beekeeper, parseSource } from './adapters.js';

export interface Locations {
    home: string;
    appData: string;
    localData: string;
    platform: string;
}
export interface Entry {
    preview: CandidatePreview;
    file: string;
    version: string;
    index: number;
    selected: boolean;
    confirmedFiles?: Map<string, string>;
}
export type Scan = { summary: SourceSummary; entries: Entry[] };
const maxSize = 8 * 1024 * 1024;
const optional = (err: unknown) => (err as NodeJS.ErrnoException).code === 'ENOENT';
async function children(folder: string, dirs: boolean, match: RegExp) {
    try {
        if ((await lstat(folder)).isSymbolicLink()) return [];
        const files = await readdir(folder, { withFileTypes: true });
        return files
            .filter(f => (dirs ? f.isDirectory() : f.isFile()) && match.test(f.name))
            .slice(0, 128)
            .map(f => join(folder, f.name));
    } catch (e) {
        if (optional(e)) return [];
        throw e;
    }
}
export async function locations(source: ImportSource, env: Locations, selected?: string) {
    const { appData, home, localData } = env;
    switch (source) {
        case 'tableplus': {
            if (selected) return [selected];
            const files: string[] = [];
            for (const base of new Set([appData, localData])) {
                for (const name of ['com.tinyapp.TablePlus', 'com.tinyapp.TablePlus-setapp', 'TablePlus']) {
                    for (const dir of [join(base, name, 'Data'), join(base, name)]) {
                        files.push(...(await children(dir, false, /^connections?\.(plist|xml|json)$/i)));
                    }
                }
            }
            return files;
        }
        case 'sequelace':
            return selected
                ? [selected]
                : [
                      join(home, 'Library/Containers/com.sequel-ace.sequel-ace/Data/Library/Application Support/Sequel Ace/Data/Favorites.plist'),
                      join(appData, 'Sequel Ace/Data/Favorites.plist'),
                  ];
        case 'dbeaver': {
            if (selected && (await lstat(selected)).isFile()) {
                if (!/^data-sources.*\.json$/i.test(basename(selected))) throw new Error('invalid');
                return [selected];
            }
            const spaces = selected ? [selected] : await children(join(env.platform === 'darwin' ? join(home, 'Library') : appData, 'DBeaverData'), true, /^workspace\d*$/i);
            const files: string[] = [];
            for (const space of spaces) {
                for (const project of [space, ...(await children(space, true, /^[^.]/))]) {
                    const dir = basename(project) === '.dbeaver' ? project : join(project, '.dbeaver');
                    files.push(...(await children(dir, false, /^data-sources.*\.json$/i)));
                }
            }
            return files;
        }
        case 'datagrip': {
            if (selected && (await lstat(selected)).isFile()) return [selected];
            const projects = selected ? [selected] : [join(home, 'DataGripProjects')];
            const files: string[] = [];
            for (const root of projects) {
                for (const project of [root, ...(await children(root, true, /^[^.]/))]) {
                    files.push(join(project, basename(project) === '.idea' ? '' : '.idea', 'dataSources.xml'));
                }
            }
            return files;
        }
        case 'beekeeper':
            return [selected || join(appData, env.platform === 'win32' ? 'beekeeper-studio' : 'Beekeeper Studio', 'app.db')];
        case 'navicat':
            return selected ? [selected] : [];
    }
}
export async function fileVersion(file: string, limit = maxSize) {
    const stat = await lstat(file);
    if (!stat.isFile() || stat.size > limit) throw new Error('invalid');
    return [stat.dev, stat.ino, stat.size, stat.mtimeMs].join(':');
}
async function optionalVersion(file: string) {
    try {
        return await fileVersion(file);
    } catch (error) {
        if (optional(error)) return '';
        throw error;
    }
}
export async function versionFor(file: string, source: ImportSource) {
    if (source === 'beekeeper') return (await fileVersion(file, 256 * 1024 * 1024)) + '|' + (await optionalVersion(file + '-wal'));
    const version = await fileVersion(file);
    return source === 'datagrip' ? version + '|' + (await optionalVersion(join(dirname(file), 'dataSources.local.xml'))) : version;
}
export async function readConfig(file: string) {
    await fileVersion(file);
    const buffer = await readFile(file);
    if (buffer.length > maxSize) throw new Error('invalid');
    if (buffer.subarray(0, 8).toString('ascii') === 'bplist00' && process.platform === 'darwin') {
        const { stdout } = await promisify(execFile)('/usr/bin/plutil', ['-convert', 'xml1', '-o', '-', '--', file], { timeout: 4500, maxBuffer: maxSize });
        return stdout;
    }
    return buffer.toString(buffer[0] === 255 && buffer[1] === 254 ? 'utf16le' : 'utf8').replace(/^\uFEFF/, '');
}
async function readBeekeeper(file: string) {
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(file, { readOnly: true, allowExtension: false });
    try {
        db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; PRAGMA busy_timeout=500');
        const table = db
            .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('saved_connection','saved_connections') AND sql NOT LIKE 'CREATE VIRTUAL%'")
            .get()?.name;
        if (table !== 'saved_connection' && table !== 'saved_connections') throw new Error('invalid');
        const allowed = [
            'id',
            'name',
            'connectionType',
            'host',
            'port',
            'username',
            'defaultDatabase',
            'database',
            'databasePath',
            'filePath',
            'socketPathEnabled',
            'ssl',
            'sslOptions',
            'sshEnabled',
            'tunnel',
            'sshKeyfilePath',
            'sshPrivateKeyPath',
            'sshHost',
            'sshPort',
            'sshUsername',
            'sshMode',
            'sshKeyfile',
            'sshBastionHost',
        ];
        const columns = db
            .prepare('PRAGMA table_info(' + table + ')')
            .all()
            .map(row => row.name);
        const selected = allowed.filter(name => columns.includes(name));
        if (!selected.includes('connectionType')) throw new Error('invalid');
        return db
            .prepare('SELECT ' + selected.join(',') + ' FROM ' + table + ' LIMIT 1001')
            .all()
            .map(beekeeper);
    } finally {
        db.close();
    }
}
async function readSource(source: ImportSource, file: string) {
    if (source === 'beekeeper') return readBeekeeper(file);
    let local: string | undefined;
    if (source === 'datagrip') {
        const path = join(dirname(file), 'dataSources.local.xml');
        if (await optionalVersion(path)) local = await readConfig(path);
    }
    return parseSource(source, await readConfig(file), local);
}
export async function scan(source: ImportSource, env: Locations, selected?: string): Promise<Scan> {
    const entries: Entry[] = [];
    const result = (state: SourceSummary['state']): Scan => ({ summary: { source, state, count: entries.length }, entries });
    if (source === 'navicat' && !selected) return result('file');
    let state: SourceSummary['state'] = 'missing';
    let errors = false;
    try {
        const paths = await locations(source, env, selected);
        const deadline = Date.now() + 12000;
        for (const file of new Set(paths)) {
            if (Date.now() > deadline) {
                errors = true;
                state = 'invalid';
                break;
            }
            try {
                const version = await versionFor(file, source);
                const rows = await readSource(source, file);
                if (rows.length + entries.length > 1000 || version !== (await versionFor(file, source))) throw new Error('invalid');
                rows.forEach((preview, index) => {
                    if (file === selected && preview.dbeaverAuth === 'preconfigured') preview.dbeaverAuth = 'selectedFile';
                    entries.push({ preview, file, version, index, selected: file === selected });
                });
                if (!errors) state = 'empty';
            } catch (error) {
                if (optional(error)) continue;
                errors = true;
                state = ['EPERM', 'EACCES'].includes((error as NodeJS.ErrnoException).code ?? '') ? 'denied' : 'invalid';
            }
        }
    } catch (error) {
        return result(['EPERM', 'EACCES'].includes((error as NodeJS.ErrnoException).code ?? '') ? 'denied' : 'invalid');
    }
    return result(entries.length ? (errors ? 'partial' : 'ready') : state);
}
