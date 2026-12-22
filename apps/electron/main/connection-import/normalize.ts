import { randomUUID } from 'node:crypto';
import type { CandidatePreview, ImportSource } from '@dory/shared/types/connection-import';
import type { ConnectionType, ConnectionTlsMode } from '@dory/shared/types/connections';

export type Fields = Record<string, unknown>;
export function record(value: unknown): Fields {
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Fields) : {};
}
export function array(value: unknown): unknown[] {
    return Array.isArray(value) ? value : value == null ? [] : [value];
}
export function text(value: unknown) {
    return ['string', 'number', 'boolean'].includes(typeof value) ? String(value).trim() : '';
}
export function fields(...sources: unknown[]) {
    const values = new Map<string, string>();
    for (const source of sources) {
        for (const [key, value] of Object.entries(record(source))) {
            const str = text(value);
            if (str) values.set(key.replace(/[-_.]/g, '').toLowerCase(), str);
        }
    }
    return (...keys: string[]) => {
        for (const key of keys) {
            const value = values.get(key.toLowerCase());
            if (value) return value;
        }
        return '';
    };
}
const types: Record<string, ConnectionType> = {
    postgres: 'postgres',
    postgresql: 'postgres',
    pgsql: 'postgres',
    pg: 'postgres',
    postgresqljdbc: 'postgres',
    mysql: 'mysql',
    mysql8: 'mysql',
    mariadb: 'mariadb',
    mysql5: 'mysql',
    mysqlnd: 'mysql',
    sqlite: 'sqlite',
    sqlite3: 'sqlite',
    duckdb: 'duckdb',
    clickhouse: 'clickhouse',
    clickhousejdbc: 'clickhouse',
    sqlserver: 'sqlserver',
    sqlservermicrosoft: 'sqlserver',
    mssql: 'sqlserver',
    sqlserverjdbc: 'sqlserver',
    mssqljdbc: 'sqlserver',
    microsoftsqlserver: 'sqlserver',
    mssqlserver: 'sqlserver',
    oracle: 'oracle',
    oraclethin: 'oracle',
    starrocks: 'starrocks',
    doris: 'doris',
    snowflake: 'snowflake',
};
const ports: Partial<Record<ConnectionType, number>> = {
    postgres: 5432,
    mysql: 3306,
    mariadb: 3306,
    oracle: 1521,
    sqlserver: 1433,
    doris: 9030,
    starrocks: 9030,
    clickhouse: 8123,
    snowflake: 443,
};
const modes: Record<string, ConnectionTlsMode> = {
    disabled: 'disable',
    disable: 'disable',
    off: 'disable',
    false: 'disable',
    '0': 'disable',
    no: 'disable',
    none: 'disable',
    preferred: 'prefer',
    prefer: 'prefer',
    require: 'require',
    required: 'require',
    on: 'require',
    true: 'require',
    '1': 'require',
    yes: 'require',
    verifyca: 'verify-ca',
    verifyfull: 'verify-identity',
    verifyidentity: 'verify-identity',
    strict: 'verify-identity',
};
const normalize = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
export const enabled = (value: string) => /^(true|yes|1|on|enabled)$/i.test(value);
function safe(value: string) {
    if (/[\0\r\n]|:\/\/|[^\s:]+:[^@\s]+@|-----BEGIN|(?:password|token|secret|pwd)\s*=/i.test(value) || value.length > 1024) return '';
    return value;
}
export function candidate(source: ImportSource, row: Fields, ssh: Fields = {}, tls: Fields = {}): CandidatePreview {
    const raw = fields(row);
    const jdbc = raw('jdbcurl', 'url')
        .replace(/^jdbc:/i, '')
        .replace(/^oracle:thin:@\/\//i, 'oracle://');
    const params: Fields = Object.create(null);
    let url: URL | undefined;
    let malformed = false;
    if (jdbc && !/^(sqlite|duckdb):/i.test(jdbc)) {
        try {
            const [address, ...suffix] = jdbc.split(';');
            url = new URL(address);
            url.searchParams.forEach((value, key) => {
                params[key] = value;
            });
            for (const pair of suffix) {
                const i = pair.indexOf('=');
                if (i > 0) params[pair.slice(0, i)] = pair.slice(i + 1);
            }
        } catch {
            malformed = true;
        }
    }
    const get = fields(params, row);
    function decode(value: string) {
        try {
            return decodeURIComponent(value);
        } catch {
            malformed = true;
            return '';
        }
    }
    const driver = safe(get('driver', 'drivertype', 'connectiontype', 'type', 'provider') || jdbc.split(':')[0]);
    const driverKey = normalize(driver);
    const type = Object.prototype.hasOwnProperty.call(types, driverKey) ? types[driverKey] : null;
    const file = type === 'sqlite' || type === 'duckdb';
    const path = file
        ? safe(get('databasepath', 'filepath', 'path', 'file', 'defaultdatabase', 'databasename', 'database') || jdbc.replace(/^(sqlite|duckdb):/i, '').split('?')[0])
        : undefined;
    const h = get('databasehost', 'hostname', 'host', 'server', 'serveraddress') || url?.hostname || '';
    const host = file ? '' : safe(h);
    const database = file ? '' : safe(get('databasename', 'defaultdatabase', 'database', 'dbname', 'serviceName') || decode(url?.pathname.slice(1) ?? ''));
    const username = file ? '' : safe(get('databaseuser', 'username', 'user', 'userid', 'uid', 'initialuser', 'databaseusername') || decode(url?.username ?? ''));
    const secure = fields(params, row, tls);
    const modeValue = secure(
        'sslmode',
        'tlsmode',
        'ssl',
        'usessl',
        'sslenabled',
        'ssluse',
        'encrypt',
        'sslactive',
        'sslrequired',
        'useencryption',
        'sslisenabled',
        'overSSL',
        'useSSLconnection',
        'sslconnection',
        'enablessl',
    );
    const ca = safe(
        secure('sslrootcert', 'caCertificatePath', 'sslca', 'sslcapath', 'sslCertificateAuthority', 'sslcaFile', 'sslcaCertPath', 'sslcaLocation', 'caCertFile') ||
            fields(tls)('ca'),
    );
    const cert = safe(
        secure('sslcert', 'clientCertificatePath', 'sslcertpath', 'sslClientCertificate', 'sslcertfile', 'sslcertificateLocation', 'clientCertFile') || fields(tls)('cert'),
    );
    const key = safe(secure('sslkey', 'clientPrivateKeyPath', 'sslkeypath', 'sslclientkey', 'sslkeyfile', 'sslkeyLocation', 'clientKeyFile') || fields(tls)('key'));
    const ciphers = secure('sslciphers', 'tlsciphers') || fields(tls)('ciphers');
    const minVersion = secure('tlsminversion', 'sslminprotocolversion') || fields(tls)('minversion');
    const maxVersion = secure('tlsmaxversion', 'sslmaxprotocolversion') || fields(tls)('maxversion');
    const tlsKey = normalize(modeValue);
    let mode: ConnectionTlsMode = Object.prototype.hasOwnProperty.call(modes, tlsKey) ? modes[tlsKey] : 'disable';
    const https = url?.protocol === 'https:' || enabled(raw('secureEndpoint'));
    if (!modeValue && (type === 'sqlserver' || https || type === 'snowflake')) mode = 'require';
    if (!modeValue && (ca || cert || key)) mode = 'verify-identity';
    if (
        mode !== 'disable' &&
        (enabled(secure('sslverify', 'verifyservercertificate', 'rejectunauthorized', 'sslrejectunauthorized')) ||
            (type === 'sqlserver' && !enabled(secure('trustservercertificate'))) ||
            (type === 'postgres' && tlsKey === 'true'))
    )
        mode = 'verify-identity';
    if (ca && mode === 'require') mode = 'verify-ca';
    const port = Number(
        (type === 'clickhouse' && get('httpport')) ||
            get('databaseport', 'port', 'portnumber') ||
            url?.port ||
            (type === 'clickhouse' && mode !== 'disable' ? 8443 : type && ports[type]) ||
            0,
    );
    const tunnel = fields(ssh);
    const sshHost = safe(tunnel('host', 'hostname', 'server') || get('sshhost', 'sshserver', 'sshhostname'));
    const sshFlag = get('overssh', 'sshtunnelenabled', 'ssh', 'usessh', 'sshenabled', 'sshuse', 'usesshtunnel', 'sshconnection', 'enablessh', 'tunnel');
    const usesSsh = enabled(sshFlag) || Object.keys(ssh).length > 0 || (!sshFlag && !!sshHost);
    const sshKey = safe(
        tunnel('keypath', 'privatekeypath', 'keyfile', 'identityfile') || get('sshkeypath', 'sshprivatekeypath', 'sshkeyfile', 'sshidentityfile', 'sshkeylocation'),
    );
    const auth = tunnel('authType', 'authMethod', 'authenticationType') || get('sshmode', 'sshauthtype', 'sshauthmethod', 'sshauthenticationtype');
    const privateKey = (!!sshKey && !/password/i.test(auth)) || /key|public/i.test(auth) || enabled(get('sshkeylocationenabled', 'sshusekey'));
    const item: CandidatePreview = {
        id: randomUUID(),
        source,
        driver,
        type,
        name: safe(get('connectionname', 'name', 'title')) || database || host || driver || 'Connection',
        host,
        port,
        database,
        username,
        path,
        ssh: usesSsh
            ? {
                  host: sshHost,
                  port: Number(tunnel('port') || get('sshport') || 22),
                  username: safe(tunnel('user', 'username') || get('sshuser', 'sshusername')),
                  authMethod: privateKey ? 'private_key' : 'password',
                  privateKeyPath: sshKey || undefined,
              }
            : undefined,
        tls: {
            mode,
            caCertificatePath: ca || undefined,
            clientCertificatePath: cert || undefined,
            clientPrivateKeyPath: key || undefined,
            serverName: safe(secure('sslservername', 'hostNameInCertificate') || fields(tls)('servername')) || undefined,
            ciphers: safe(ciphers) || undefined,
            minVersion: safe(minVersion) || undefined,
            maxVersion: safe(maxVersion) || undefined,
        },
        options: {},
        requiredFiles: [],
    };
    if (!type) item.issue = 'unsupported';
    else if (malformed || (!file && h && (!host || /[@/\\\s,;]/.test(host)))) item.issue = 'invalid';
    else if (
        (modeValue && !Object.prototype.hasOwnProperty.call(modes, tlsKey)) ||
        enabled(get('unsupportedsecurity')) ||
        ((ciphers || minVersion || maxVersion) && (mode === 'disable' || type === 'clickhouse' || type === 'snowflake')) ||
        (ciphers && !safe(ciphers)) ||
        [minVersion, maxVersion].some(value => value && !/^TLSv1(?:\.[123])?$/.test(value)) ||
        (item.tls.serverName && !['postgres', 'sqlserver'].includes(type)) ||
        enabled(get('usesocket')) ||
        (sshFlag && !usesSsh && !/^(false|no|0|off|disabled)$/i.test(sshFlag)) ||
        (mode === 'disable' && (https || !!(ca || cert || key))) ||
        (type === 'sqlserver' && ['prefer', 'verify-ca'].includes(mode)) ||
        (type === 'snowflake' && !!(ca || cert || key)) ||
        (enabled(secure('sslverify', 'verifyservercertificate')) && mode === 'disable') ||
        get('sshfingerprint', 'sshjumpserver', 'proxyhost') ||
        tunnel('fingerprint', 'jumpHost', 'proxyHost') ||
        (usesSsh && (file || type === 'snowflake' || /agent|kerberos|gssapi/i.test(auth))) ||
        (mode !== 'disable' && (file || type === 'oracle')) ||
        (type === 'snowflake' && (mode === 'disable' || /key|oauth/i.test(get('authmethod', 'authenticator')))) ||
        (type === 'clickhouse' && (mode === 'prefer' || ((cert || key) && mode !== 'verify-identity'))) ||
        (mode === 'disable' && Object.keys(tls).length > 0 && enabled(fields(tls)('enabled')))
    )
        item.issue = 'security';
    if (file) item.requiredFiles.push('path');
    if (item.ssh?.authMethod === 'private_key') item.requiredFiles.push('privateKey');
    if (mode !== 'disable') {
        if (ca || (type === 'clickhouse' && mode.startsWith('verify'))) item.requiredFiles.push('caCertificatePath');
        if (cert || key || (type === 'clickhouse' && mode === 'verify-identity')) item.requiredFiles.push('clientCertificatePath', 'clientPrivateKeyPath');
    }
    if (type === 'postgres') {
        for (const name of ['schema', 'application_name', 'statement_timeout', 'connection_timeout', 'request_timeout', 'channel_binding']) {
            const value = safe(get(name.replace(/_/g, ''), name === 'schema' ? 'currentschema' : ''));
            if (value) item.options[name] = value;
        }
    }
    if (type && ['mysql', 'mariadb', 'starrocks', 'doris', 'sqlserver'].includes(type)) {
        for (const name of ['connect_timeout', 'request_timeout', 'query_timeout']) {
            const value = Number(get(name.replace(/_/g, '')));
            if (Number.isSafeInteger(value) && value > 0) item.options[name] = value;
        }
        if (type !== 'sqlserver') {
            for (const name of ['charset', 'timezone']) {
                const value = safe(get(name));
                if (value) item.options[name] = value;
            }
        }
    }
    if (type === 'snowflake') {
        item.options.account = safe(get('account')) || host;
        for (const name of ['schema', 'warehouse', 'role']) if (get(name)) item.options[name] = safe(get(name));
    }
    return item;
}
