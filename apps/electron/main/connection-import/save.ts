import { readFile } from 'node:fs/promises';
import type { CandidatePreview, ImportDecision, ImportResult } from '@dory/shared/types/connection-import';
import { type Entry, fileVersion, readConfig, versionFor } from './discovery.js';
import { array, record, text } from './normalize.js';
import { exportPasswords } from './adapters.js';

function string(value: unknown) {
    if (typeof value !== 'string' || value.length > 1024 || /[\r\n\0]|:\/\/|-----BEGIN|(?:password|token|secret|pwd)\s*=/i.test(value)) throw new Error('invalid');
    return value.trim();
}
function host(value: unknown) {
    const name = string(value);
    if (!name || /[\s@/\\,;?#]/.test(name)) throw new Error('invalid');
    return name;
}
function port(value: unknown) {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 65535) throw new Error('invalid');
    return value;
}

export type Credentials = { password?: string; sshPassword?: string; privateKey?: string; passphrase?: string; tlsPassphrase?: string };
export function payloadFor(item: CandidatePreview, decision: ImportDecision, credentials: Credentials) {
    if (!item.type || item.issue || item.requiredFiles.length) throw new Error('invalid');
    const edits = decision.edits;
    const local = item.type === 'sqlite' || item.type === 'duckdb';
    const name = string(edits.name ?? item.name);
    const username = string(edits.username ?? item.username);
    if (!name || (!local && !username) || (local && !item.path)) throw new Error('invalid');
    const database = string(edits.database ?? item.database) || null;
    const server = local ? null : host(edits.host ?? item.host);
    const dbPort = local ? null : port(edits.port ?? item.port);
    const isClickhouse = item.type === 'clickhouse';
    const options = { ...item.options };
    if (isClickhouse) {
        options.protocol = item.tls.mode === 'disable' ? 'http' : 'https';
        options.ssl = item.tls.mode !== 'disable';
    }
    if (item.type === 'snowflake' && server && (!options.account || edits.host !== undefined)) options.account = server;
    const ssh = item.ssh
        ? {
              enabled: true,
              authMethod: item.ssh.authMethod,
              username: string(edits.sshUsername ?? item.ssh.username),
              host: host(edits.sshHost ?? item.ssh.host),
              port: port(edits.sshPort ?? item.ssh.port),
              passphrase: item.ssh.authMethod === 'private_key' ? credentials.passphrase : undefined,
              privateKey: item.ssh.authMethod === 'private_key' ? credentials.privateKey : undefined,
              password: item.ssh.authMethod === 'password' ? credentials.sshPassword : undefined,
          }
        : null;
    if (ssh && (!ssh.username || (ssh.authMethod === 'private_key' && !ssh.privateKey))) throw new Error('invalid');
    return {
        connection: {
            name,
            type: item.type,
            host: server,
            port: isClickhouse ? 9000 : dbPort,
            httpPort: isClickhouse ? dbPort : null,
            database,
            path: local ? item.path : null,
            options: JSON.stringify(options),
        },
        identities: local ? [] : [{ name: 'Default', username, database, password: credentials.password, isDefault: true, enabled: true }],
        ssh,
        tls: !local && item.type !== 'snowflake' && item.type !== 'oracle' ? { ...item.tls, clientPrivateKeyPassphrase: credentials.tlsPassphrase } : null,
    };
}
export type CreatePayload = ReturnType<typeof payloadFor>;
export interface Destination {
    list(): Promise<unknown[]>;
    create(payload: CreatePayload): Promise<string>;
}

// Check the current organization again at commit, including connections created since preview.
function targetsOf(row: unknown) {
    const { connection, identities, ssh } = record(row);
    const c = record(connection);
    const tunnel = record(ssh);
    const path = text(c.path);
    if (c.type === 'sqlite' || c.type === 'duckdb') return [JSON.stringify([c.type, /^[a-z]:\\/i.test(path) ? path.toLowerCase().replace(/\\/g, '/') : path])];
    return array(identities).map(raw => {
        const identity = record(raw);
        return JSON.stringify([
            c.type,
            text(c.host).toLowerCase(),
            Number(c.httpPort ?? c.port),
            text(identity.database ?? c.database),
            text(identity.username),
            ...(tunnel.enabled ? [text(tunnel.host).toLowerCase(), Number(tunnel.port ?? 22), text(tunnel.username)] : []),
        ]);
    });
}
const savedName = (row: unknown) => text(record(record(row).connection).name);
type Readers = Map<string, ReturnType<typeof exportPasswords>>;
async function unchanged(entry: Entry) {
    if (entry.version !== (await versionFor(entry.file, entry.preview.source))) return false;
    for (const [path, version] of entry.confirmedFiles ?? []) {
        if (version !== (await fileVersion(path, Number.MAX_SAFE_INTEGER))) return false;
    }
    return true;
}
async function getCredentials(entry: Entry, decision: ImportDecision, include: boolean, readers: Readers) {
    const item = entry.preview;
    const credentials: Credentials = {};
    if (item.ssh?.authMethod === 'private_key' && item.ssh.privateKeyPath) {
        await fileVersion(item.ssh.privateKeyPath, 128 * 1024);
        const key = await readFile(item.ssh.privateKeyPath, 'utf8');
        if (!/^-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(key.trim())) throw new Error('invalid');
        credentials.privateKey = key;
    }
    const changed = Object.keys(decision.edits).some(key => key !== 'name');
    if (
        include &&
        entry.selected &&
        !changed &&
        (item.source === 'tableplus' || item.source === 'navicat' || item.source === 'datagrip' || (item.source === 'dbeaver' && item.dbeaverAuth === 'selectedFile'))
    ) {
        const lookup = readers.get(entry.file) ?? exportPasswords(item.source, await readConfig(entry.file));
        readers.set(entry.file, lookup);
        Object.assign(credentials, lookup(entry.index, item));
    }
    if (include && decision.credentials) {
        for (const field of ['password', 'sshPassword', 'passphrase', 'tlsPassphrase'] as const) {
            const value = decision.credentials[field];
            if (typeof value === 'string' && value.length > 0 && value.length <= 8192) credentials[field] = value;
        }
    }
    return credentials;
}

export async function saveBatch(
    entries: Map<string, Entry>,
    decisions: ImportDecision[],
    include: boolean,
    destination: Destination,
    completed: Map<string, ImportResult>,
    cancelled: () => boolean,
) {
    const results: ImportResult[] = [];
    // Parse a selected export at most once per commit, never retain it in the session.
    const readers: Readers = new Map();
    const existing = await destination.list();
    const names = new Set(existing.map(savedName));
    const targets = new Set(existing.flatMap(targetsOf));
    for (const decision of decisions) {
        const { id } = decision;
        const entry = entries.get(id);
        const previous = completed.get(id);
        if (previous) {
            results.push(previous);
            continue;
        }
        if (cancelled()) {
            results.push({ id, status: 'skipped', issue: 'cancelled' });
            continue;
        }
        if (!entry || entry.preview.issue || entry.preview.requiredFiles.length) {
            results.push({ id, status: 'skipped', issue: entry?.preview.issue ?? 'required' });
            continue;
        }
        let payload: CreatePayload;
        try {
            if (!(await unchanged(entry))) {
                results.push({ id, status: 'skipped', issue: 'changed' });
                continue;
            }
            const credentials = await getCredentials(entry, decision, include, readers);
            payload = payloadFor(entry.preview, decision, credentials);
            if (names.has(payload.connection.name) || (!decision.separate && targetsOf(payload).some(target => targets.has(target)))) {
                results.push({ id, status: 'skipped', issue: 'duplicate' });
                continue;
            }
            if (!(await unchanged(entry))) {
                results.push({ id, status: 'skipped', issue: 'changed' });
                continue;
            }
        } catch {
            results.push({ id, status: 'failed', issue: 'invalid' });
            continue;
        }
        if (cancelled()) {
            results.push({ id, status: 'skipped', issue: 'cancelled' });
            continue;
        }
        try {
            const connectionId = await destination.create(payload);
            names.add(payload.connection.name);
            for (const target of targetsOf(payload)) targets.add(target);
            const incomplete = payload.identities.length > 0 && (!payload.identities[0].password || (payload.ssh?.authMethod === 'password' && !payload.ssh.password));
            const result: ImportResult = { id, status: 'created', connectionId, issue: incomplete ? 'missingPassword' : undefined };
            completed.set(id, result);
            results.push(result);
        } catch {
            // The create transaction can commit before the sync queue or transport reports a failure.
            let uncertain = true;
            try {
                uncertain = (await destination.list()).some(row => savedName(row) === payload.connection.name);
            } catch {
                /* Unknown write outcome. */
            }
            const result: ImportResult = { id, status: 'failed', issue: uncertain ? 'uncertain' : 'failed' };
            if (uncertain) completed.set(id, result);
            results.push(result);
        }
    }
    return results;
}
