import { XMLParser, XMLValidator } from 'fast-xml-parser';
import type { CandidatePreview, ImportSource } from '@dory/shared/types/connection-import';
import { array, candidate, enabled, fields, record, text, type Fields } from './normalize.js';

function validateXml(input: string) {
    if (/<!DOCTYPE|<!ENTITY|<\?xml-stylesheet/i.test(input) || XMLValidator.validate(input) !== true) throw new Error('invalid');
}

function xml(input: string) {
    validateXml(input);
    return record(
        new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '', parseTagValue: false, processEntities: true, htmlEntities: false, maxNestedTags: 48 }).parse(input),
    );
}

// A plist dictionary alternates keys and values. Keep their order, ignore opaque data,
// and strip only the standard Apple declaration without resolving the external DTD.
function plistChildren(value: unknown) {
    return array(value).filter(node => !('#text' in record(node)));
}

function plistValue(node: unknown, depth = 0): unknown {
    if (depth > 40) throw new Error('invalid');
    const entry = record(node);
    if (Array.isArray(entry.array)) return plistChildren(entry.array).map(value => plistValue(value, depth + 1));
    if (Array.isArray(entry.dict)) {
        const result: Fields = Object.create(null);
        const children = plistChildren(entry.dict);
        for (let i = 0; i < children.length; i += 2) {
            const key = record(array(record(children[i]).key)[0])['#text'];
            if (typeof key !== 'string' || i + 1 >= children.length) throw new Error('invalid');
            result[key] = plistValue(children[i + 1], depth + 1);
        }
        return result;
    }
    if ('true' in entry || 'false' in entry) return 'true' in entry;
    const scalar = entry.string ?? entry.integer ?? entry.real;
    return typeof scalar === 'undefined' ? undefined : (record(array(scalar)[0])['#text'] ?? '');
}

function favoritesDocument(input: string) {
    if (!input.trimStart().startsWith('<')) return JSON.parse(input);
    if (!/<plist[\s>]/.test(input)) return xml(input);
    const body = input.replace(/<!DOCTYPE plist PUBLIC "-\/\/Apple\/\/DTD PLIST 1\.0\/\/EN" "https?:\/\/www\.apple\.com\/DTDs\/PropertyList-1\.0\.dtd">/, '');
    validateXml(body);
    const parser = new XMLParser({ preserveOrder: true, ignoreDeclaration: true, trimValues: false, parseTagValue: false, maxNestedTags: 48 });
    const document = array(parser.parse(body))
        .map(record)
        .find(node => node.plist);
    const children = plistChildren(document?.plist);
    if (children.length !== 1) throw new Error('invalid');
    return plistValue(children[0]);
}

function properties(input: unknown) {
    const values: Fields = Object.create(null);
    for (const prop of array(input)) {
        const { name, value } = record(prop);
        if (typeof name === 'string') values[name] = value;
    }
    return values;
}

// DBeaver can keep a full HTTP endpoint in the ClickHouse host field and also
// interpolate it into a JDBC URL, e.g. jdbc:clickhouse://https://db.example:8443.
function clickhouseAddress(config: Fields) {
    const host = text(config.host);
    const parts = /^(https?:\/\/)?(\[[\da-f:]+\]|[^\s:/@,;?#\\]+)(?::(\d+))?\/?$/i.exec(host);
    if (!parts || (!parts[1] && !parts[3])) return config;
    const [, scheme, hostname, embedded] = parts;
    const port = text(config.port) || embedded;
    const url = text(config.url).replace(/^jdbc:clickhouse:\/\/(?=https?:\/\/)/i, '');
    const conflict = embedded && Number(embedded) !== Number(port);
    return {
        ...config,
        host: hostname,
        port,
        url,
        secureEndpoint: scheme?.toLowerCase() === 'https://',
        ambiguousPort: !!conflict,
    };
}

function dbeaverRows(input: string) {
    const root = record(JSON.parse(input));
    if (!root.connections) throw new Error('invalid');
    return Object.values(record(root.connections)).map(record);
}

// Only the documented native preconfiguration fields in a data-sources file.
// A save-password preference does not say whether any credential is available.
function nativePreconfiguration(config: Fields) {
    if (config['auth-model'] !== 'native') return {};
    const auth = record(config['auth-properties']);
    const username = text(auth.userName);
    if (!username || username.includes('${')) return {};
    const value = auth.userPassword;
    const password = typeof value === 'string' && value.length > 0 && value.length <= 8192 && !value.includes('${') ? value : undefined;
    return { username, password };
}

function dbeaver(input: string) {
    return dbeaverRows(input).map(row => {
        const driver = row.driver === 'mariaDB' || row.driver === 'mariadb' ? 'mariadb' : row.provider || row.driver,
            config: Fields = /^clickhouse$/i.test(text(driver)) ? clickhouseAddress(record(row.configuration)) : record(row.configuration),
            props = record(config.properties);
        let ssh: Fields = {},
            tls: Fields = {},
            unsupported = false;
        for (const [name, raw] of Object.entries(record(config.handlers))) {
            const handler = record(raw);
            if (!enabled(text(handler.enabled))) continue;
            if (/ssh/i.test(name) && Object.keys(ssh).length) unsupported = true;
            const settings = { ...handler, ...record(handler.properties) };
            if (/ssh/i.test(name)) ssh = settings;
            else if (/ssl|tls/i.test(name)) tls = { ssl: true, ...settings };
            else unsupported = true;
        }
        const network = record(config.network);
        const get = fields(config);
        const auth = nativePreconfiguration(config);
        const item = candidate(
            'dbeaver',
            {
                ...row,
                ...config,
                ...props,
                ...(auth.username ? { username: auth.username } : {}),
                name: row.name,
                driver,
                unsupportedSecurity:
                    unsupported ||
                    !!config.ambiguousPort ||
                    !!get('networkProfileId', 'networkProfile') ||
                    !!network.profileId ||
                    /kerberos|oauth|integrated|aws/i.test(get('authmodel', 'authmodelid')),
            },
            ssh,
            tls,
        );
        if (!item.issue && item.type !== 'sqlite' && item.type !== 'duckdb') {
            if (auth.password && auth.username === item.username) item.dbeaverAuth = 'preconfigured';
            else if (row['save-password'] === true) item.dbeaverAuth = 'saveEnabled';
        }
        return item;
    });
}
function datagripRows(raw: string) {
    const document = xml(raw);
    const components = record(document.project || document.application).component || document.component;
    if (!components) throw new Error('invalid');
    return array(components).flatMap(component => array(record(component)['data-source']).map(record));
}
function datagrip(input: string, local?: string) {
    const extras = new Map((local ? datagripRows(local) : []).map(entry => [entry.uuid, entry]));
    return datagripRows(input).map(entry => {
        const data = { ...entry, ...(entry.uuid ? extras.get(entry.uuid) : undefined) };
        const url = text(data['jdbc-url']);
        const props = properties(record(data['jdbc-additional-properties']).property);
        const ssh = record(data['ssh-settings']),
            ssl = record(data['ssl-settings']);
        const usesSsh =
            enabled(text(data['use-ssh-tunnel'])) || enabled(text(data['ssh-enabled'])) || !!data['ssh-tunnel'] || !!data['ssh-config-id'] || enabled(text(ssh.enabled));
        const usesTls = enabled(text(data['use-ssl'])) || enabled(text(data['ssl-enabled'])) || enabled(text(ssl.enabled));
        return candidate(
            'datagrip',
            {
                ...data,
                ...props,
                driver: data['driver-ref'] || url.split(':')[1],
                jdbcUrl: url,
                username: data['user-name'],
                unsupportedSecurity: !!data['ssh-config-id'] || !!data['ssh-tunnel'] || /kerberos|oauth|aws|sso/i.test(text(data['auth-provider'])),
            },
            usesSsh ? { ...ssh, enabled: true } : {},
            usesTls ? { ...ssl, ssl: true, sslMode: ssl.mode } : {},
        );
    });
}

function favorites(value: unknown, source: 'tableplus' | 'sequelace', depth = 0): CandidatePreview[] {
    if (depth > 24) throw new Error('invalid');
    if (Array.isArray(value)) return value.flatMap(entry => favorites(entry, source, depth + 1));
    const obj = record(value),
        get = fields(obj);
    for (const key of ['Favorites Root', 'Children', 'children', 'Connections', 'connections', 'Connection', 'connection', 'Favorites', 'Groups']) {
        // TablePlus 6.8 also stores a Favorites dictionary inside each connection.
        if (key === 'Favorites' && source === 'tableplus' && get('driver', 'databasehost', 'databasepath')) continue;
        if (obj[key]) return favorites(obj[key], source, depth + 1);
    }
    if (!get('name', 'connectionName', 'host', 'databasehost', 'driver')) return [];
    if (source === 'sequelace') return [candidate(source, { ...obj, driver: 'mysql', useSSH: get('type') === '2', useSocket: get('type') === '1' })];
    const data = { ...obj, ...record(obj.ConnectionInfo) };
    const { ServerAddress, ServerPort, ServerUser, ...connection } = data;
    const settings = fields(connection);
    const item = candidate(source, {
        ...connection,
        ssh: settings('isOverSSH', 'SSHEnabled', 'SSH', 'UseSSH'),
        sshHost: settings('sshHost') || ServerAddress,
        sshPort: settings('sshPort') || ServerPort,
        sshUser: settings('sshUser', 'sshUsername') || ServerUser,
        sshUseKey: settings('isUsePrivateKey', 'sshUseKey'),
        useSocket: settings('isUseSocket', 'useSocket'),
        // Never guess which certificate each position in a TablePlus key array represents.
        unsupportedSecurity: array(data.TlsKeyPaths).some(path => !!text(path)) || !!text(data.ServerNameIndication),
    });
    if (!settings('connectionName', 'name', 'title') && item.host && item.port) item.name = item.host + ':' + item.port;
    return [item];
}

function parseJsonObject(value: unknown) {
    if (typeof value !== 'string' || !value.trim().startsWith('{')) return record(value);
    return record(JSON.parse(value));
}
export function beekeeper(row: Fields) {
    const ssl = parseJsonObject(row.sslOptions);
    return candidate(
        'beekeeper',
        {
            ...row,
            ...record(row.options),
            driver: row.connectionType,
            username: row.username,
            database: row.defaultDatabase,
            ssh: row.sshEnabled ?? row.tunnel,
            unsupportedSecurity: enabled(text(row.socketPathEnabled)) || !!row.sshBastionHost,
        },
        {},
        ssl,
    );
}

function navicatRows(input: string) {
    const root = xml(input);
    if (!root.Connections) throw new Error('invalid');
    return array(record(root.Connections).Connection).map(record);
}
export function parseSource(source: ImportSource, input: string, local?: string): CandidatePreview[] {
    switch (source) {
        case 'dbeaver':
            return dbeaver(input);
        case 'datagrip':
            return datagrip(input, local);
        case 'navicat':
            return navicatRows(input).map(row =>
                candidate(source, {
                    ...row,
                    driver: row.ConnType ?? row.Type,
                    ssh: row.SSH ?? row.UseSSH,
                    ssl: row.SSL ?? row.UseSSL,
                    unsupportedSecurity: enabled(text(row.HTTP)),
                }),
            );
        case 'tableplus':
        case 'sequelace':
            return favorites(favoritesDocument(input), source);
        default:
            throw new Error('invalid');
    }
}

// Only explicitly selected exports with an unambiguous plain-text field are eligible.
// Never turn an encrypted Password attribute or an OS credential reference into a password.
export function exportPasswords(source: 'tableplus' | 'navicat' | 'datagrip' | 'dbeaver', input: string) {
    if (source === 'dbeaver') {
        const rows = dbeaverRows(input);
        return (index: number, target: CandidatePreview) => {
            if (target.dbeaverAuth !== 'selectedFile') return {};
            const auth = nativePreconfiguration(record(rows[index]?.configuration));
            return auth.username === target.username ? { password: auth.password } : {};
        };
    }
    if (source === 'datagrip') {
        const rows = datagripRows(input);
        return (index: number, target: CandidatePreview) => {
            const value = text(rows[index]?.['jdbc-url']);
            if (!/^jdbc:(postgresql|mysql|mariadb):\/\//i.test(value) || target.ssh || value.includes(';')) return {};
            const address = new URL(value.slice(5));
            const user = decodeURIComponent(address.username) || address.searchParams.get('user');
            const matching = candidate('datagrip', { url: value });
            if (
                !user ||
                user !== target.username ||
                matching.type !== target.type ||
                matching.host !== target.host ||
                matching.port !== target.port ||
                matching.database !== target.database ||
                matching.tls.mode !== target.tls.mode
            )
                return {};
            return { password: decodeURIComponent(address.password) || address.searchParams.get('password') || undefined };
        };
    }
    const entries: unknown = source === 'navicat' ? navicatRows(input) : favoritesDocument(input);
    if (!Array.isArray(entries) || (source === 'tableplus' && !entries.every(value => typeof record(value).Driver === 'string' && favorites(value, 'tableplus').length === 1)))
        return () => ({});
    return (index: number) => {
        const row = record(entries[index]);
        const password = typeof row.PlainTextPassword === 'string' ? row.PlainTextPassword : undefined;
        const sshPassword = typeof row.PlainTextSSHPassword === 'string' ? row.PlainTextSSHPassword : undefined;
        return { password, sshPassword };
    };
}
