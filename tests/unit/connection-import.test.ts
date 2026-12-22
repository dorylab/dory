import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { parseSource } from '../../apps/electron/main/connection-import/adapters';
import { scan, type Entry } from '../../apps/electron/main/connection-import/discovery';
import { candidate } from '../../apps/electron/main/connection-import/normalize';
import { payloadFor, saveBatch } from '../../apps/electron/main/connection-import/save';
import { review } from '../../apps/web/app/(app)/[organization]/connections/components/connection-import/preview';
import { sanitizeConnectionSyncPayload } from '../../apps/web/lib/actions/server/domains/connection/sanitize';

const sample = { Driver: 'PostgreSQL', ConnectionName: 'Orders', DatabaseHost: 'orders.example', DatabaseUser: 'reader', DatabasePort: '5432', DatabaseName: 'orders' };
const project =
    '<project><component name="DataSourceManagerImpl"><data-source name="Orders" uuid="test"><driver-ref>postgresql</driver-ref><jdbc-url>jdbc:postgresql://orders.example:5432/orders?sslmode=verify-full</jdbc-url></data-source></component></project>';
const json = JSON.stringify({
    connections: {
        one: {
            name: 'Orders',
            provider: 'postgresql',
            configuration: {
                host: 'orders.example',
                port: '5432',
                database: 'orders',
                properties: { application_name: 'reporting' },
                handlers: { 'ssh_tunnel@network-handler': { enabled: true, properties: { host: 'bastion', port: '22', username: 'ssh' } } },
            },
        },
    },
});
const navicat =
    '<Connections><Connection ConnectionName="Warehouse" ConnType="MYSQL" Host="sales.example" Port="3306" UserName="analyst" Password="not-plaintext" /></Connections>';
const decision = (id: string) => ({ id, edits: {}, separate: false });

for (const platform of ['win32', 'darwin']) {
    test(platform + ' discovery uses only supported locations and separates parse failures', async t => {
        const home = await mkdtemp(join(tmpdir(), 'dory-import-'));
        t.after(() => rm(home, { recursive: true, force: true }));
        const env = { home, appData: join(home, 'app'), localData: join(home, 'local'), platform };
        const put = async (file: string, content: string) => {
            await mkdir(dirname(file), { recursive: true });
            await writeFile(file, content);
        };
        const dbPath = join(env.appData, platform === 'win32' ? 'beekeeper-studio/app.db' : 'Beekeeper Studio/app.db');
        await mkdir(dirname(dbPath), { recursive: true });
        const db = new DatabaseSync(dbPath);
        db.exec(
            "CREATE TABLE saved_connection(name,connectionType,host,port,username,password); INSERT INTO saved_connection VALUES('Bee','mysql','example',3306,'reader','DO_NOT_COPY')",
        );
        db.close();
        const rows = await scan('beekeeper', env);
        assert.equal(rows.entries[0].preview.type, 'mysql');
        assert.doesNotMatch(JSON.stringify(rows), /DO_NOT_COPY/);
        const workspace = join(platform === 'darwin' ? join(home, 'Library') : env.appData, 'DBeaverData/workspace6/General/.dbeaver');
        await put(join(workspace, 'data-sources.json'), json);
        await put(join(workspace, 'data-sources-bad.json'), '{');
        const found = await scan('dbeaver', env);
        assert.equal(found.summary.state, 'partial');
        assert.equal(found.entries[0].preview.ssh?.host, 'bastion');
        assert.equal(found.entries[0].preview.options.application_name, 'reporting');
        await put(join(home, 'DataGripProjects/Default/.idea/dataSources.xml'), project);
        await put(
            join(home, 'DataGripProjects/Default/.idea/dataSources.local.xml'),
            '<project><component><data-source uuid="test"><user-name>reader</user-name></data-source></component></project>',
        );
        const data = (await scan('datagrip', env)).entries[0].preview;
        assert.equal(data.username, 'reader');
        assert.equal(data.tls.mode, 'verify-identity');
        assert.equal(data.database, 'orders');
        await put(join(platform === 'darwin' ? env.appData : env.localData, 'com.tinyapp.TablePlus/Data/Connections.json'), JSON.stringify([sample]));
        assert.equal((await scan('tableplus', env)).entries[0].preview.name, 'Orders');
        if (platform === 'darwin' && process.platform === 'darwin') {
            const plist =
                '<?xml version="1.0"?><plist version="1.0"><dict><key>Favorites Root</key><dict><key>Children</key><array><dict><key>name</key><string>Ace</string><key>host</key><string>ace.example</string><key>user</key><string>reader</string></dict></array></dict></dict></plist>';
            await put(join(env.appData, 'Sequel Ace/Data/Favorites.plist'), plist);
            assert.equal((await scan('sequelace', env)).entries[0].preview.type, 'mysql');
            await put(
                join(env.appData, 'com.tinyapp.TablePlus/Data/Connections.plist'),
                plist.replace('Ace', 'Plus').replace('<key>host</key>', '<key>Driver</key><string>MySQL</string><key>host</key>'),
            );
            execFileSync('/usr/bin/plutil', ['-convert', 'binary1', '--', join(env.appData, 'com.tinyapp.TablePlus/Data/Connections.plist')]);
            assert.equal((await scan('tableplus', env)).entries.length, 2);
        }
        const file = join(home, 'export.ncx');
        await put(file, navicat);
        assert.equal((await scan('navicat', env)).summary.state, 'file');
        const result = await scan('navicat', env, file);
        assert.equal(result.entries[0].preview.type, 'mysql');
        assert.equal(result.entries[0].preview.username, 'analyst');
        assert.doesNotMatch(JSON.stringify(result), /not-plaintext/);
    });
}
test('unsupported types, unsafe sources and credential fields never fall through to another driver', () => {
    assert.equal(candidate('tableplus', { Driver: 'Redis' }).issue, 'unsupported');
    assert.equal(candidate('tableplus', { ...sample, sshFingerprint: 'pinned' }).issue, 'security');
    assert.equal(candidate('tableplus', { ...sample, sslmode: 'unknown' }).issue, 'security');
    assert.throws(() => parseSource('navicat', '<!DOCTYPE test [<!ENTITY x SYSTEM "file:///example">]>' + navicat));
    const entry = candidate('datagrip', { driver: 'postgresql', url: 'jdbc:postgresql://user:secret@example:5432/db?password=secret&sslmode=require' });
    assert.doesNotMatch(JSON.stringify(entry), /secret/);
    assert.equal(entry.tls.mode, 'require');
    assert.equal(entry.username, 'user');
});
test('review recomputes conflicts, names and independent tunnels after editing', () => {
    const a = candidate('tableplus', sample);
    const b = candidate('dbeaver', { ...sample, DatabaseUser: '' });
    assert.equal(review([a, b], {}, [])[1].reason, 'required');
    const selected = { [b.id]: { edits: { username: 'reader' } } };
    assert.equal(review([a, b], selected, [])[1].duplicate, true);
    assert.equal(review([a, b], { [b.id]: { edits: { username: 'writer' } } }, [])[1].name, 'Orders copy');
    b.tls.mode = 'verify-ca';
    const rows = review([a, b], selected, []);
    assert.ok(rows.every(r => r.conflict && !r.selected));
    assert.ok(review([a, b], { [a.id]: { checked: true }, [b.id]: { ...selected[b.id], checked: true } }, []).every(r => r.selected));
    const tunnels = ['first', 'second'].map(host => candidate('dbeaver', sample, { host, username: 'ssh' }));
    assert.ok(review(tunnels, {}, []).every(r => r.selected));
});
test('SSH and TLS credentials stay out of sync while typed settings survive', () => {
    const item = candidate('dbeaver', { ...sample, sslmode: 'verify-full', schema: 'reports' }, { host: 'jump', username: 'user' });
    const payload = payloadFor(item, decision(item.id), { password: 'SECRET', sshPassword: 'SSH_SECRET' });
    assert.equal(payload.tls?.mode, 'verify-identity');
    assert.equal(JSON.parse(payload.connection.options).schema, 'reports');
    const sanitized = sanitizeConnectionSyncPayload({
        ...payload,
        ssh: { ...payload.ssh, privateKey: 'KEY_SECRET', passphrase: 'PASS_SECRET' },
        tls: { ...payload.tls, clientPrivateKeyContent: 'TLS_SECRET' },
    });
    assert.doesNotMatch(JSON.stringify(sanitized), /SECRET/);
    assert.equal(payload.ssh?.password, 'SSH_SECRET');
});
test('commit only processes chosen records once and rechecks a changed source', async t => {
    const home = await mkdtemp(join(tmpdir(), 'dory-import-'));
    t.after(() => rm(home, { recursive: true, force: true }));
    const file = join(home, 'fixture.json');
    await writeFile(file, JSON.stringify([sample, { ...sample, ConnectionName: 'Second' }]));
    const { entries } = await scan('tableplus', { home, appData: home, localData: home, platform: 'darwin' }, file);
    const map = new Map<string, Entry>(entries.map(e => [e.preview.id, e]));
    const first = decision(entries[0].preview.id);
    const second = decision(entries[1].preview.id);
    let calls = 0;
    const destination = {
        list: async () => [],
        create: async () => {
            calls++;
            return 'saved';
        },
    };
    const saved = payloadFor(entries[0].preview, { ...first, edits: { name: 'Different name' } }, {});
    const race = { ...destination, list: async () => [saved] };
    assert.equal((await saveBatch(map, [first], false, race, new Map(), () => false))[0].issue, 'duplicate');
    assert.equal(calls, 0);
    const completed = new Map();
    for (let i = 0; i < 2; i++) assert.equal((await saveBatch(map, [first], false, destination, completed, () => false))[0].status, 'created');
    assert.equal(calls, 1);
    assert.equal((await saveBatch(map, [second], false, destination, completed, () => true))[0].issue, 'cancelled');
    const records: unknown[] = [];
    const interrupted = {
        list: async () => records,
        create: async () => {
            records.push({ connection: { name: 'Second', id: 'actual' } });
            throw new Error('response lost');
        },
    };
    assert.equal((await saveBatch(map, [second], false, interrupted, new Map(), () => false))[0].issue, 'uncertain');
    await writeFile(file, '[]');
    assert.equal((await saveBatch(map, [second], false, destination, completed, () => false))[0].issue, 'changed');
    assert.equal(calls, 1);
});

test('only explicit, selected plaintext is eligible and unchecking discards all passwords', async t => {
    const home = await mkdtemp(join(tmpdir(), 'dory-export-'));
    t.after(() => rm(home, { recursive: true, force: true }));
    const file = join(home, 'sample.ncx');
    await writeFile(file, navicat.replace('Password="not-plaintext"', 'PlainTextPassword="test-only"'));
    const { entries } = await scan('navicat', { home, appData: home, localData: home, platform: 'darwin' }, file);
    const id = entries[0].preview.id;
    assert.doesNotMatch(JSON.stringify(entries), /test-only/);
    const saved: (string | undefined)[] = [];
    const destination = {
        list: async () => [],
        create: async (payload: ReturnType<typeof payloadFor>) => {
            saved.push(payload.identities[0].password);
            return 'saved';
        },
    };
    const map = new Map([[id, entries[0]]]);
    const submit = (include: boolean, overrides: Partial<Parameters<typeof payloadFor>[1]>) =>
        saveBatch(map, [{ ...decision(id), ...overrides }], include, destination, new Map(), () => false);
    await submit(true, {});
    await submit(false, { credentials: { password: 'ignore' } });
    await submit(true, { edits: { host: 'new.example' } });
    await submit(true, { credentials: { password: 'manual' } });
    assert.deepEqual(saved, ['test-only', undefined, undefined, 'manual']);
});
test('escaped JDBC properties, unknown auth and disabled tunnels do not become direct connections by mistake', () => {
    const [row] = parseSource('datagrip', project.replace('?sslmode=verify-full', '?application_name=sample&amp;sslmode=verify-full'));
    assert.equal(row.tls.mode, 'verify-identity');
    assert.equal(row.options.application_name, 'sample');
    const unsafe = candidate('tableplus', { ...sample, SSHEnabled: true, SSHHost: 'jump.example', SSHMode: 'agent' });
    assert.equal(unsafe.issue, 'security');
    assert.throws(() => payloadFor(unsafe, decision(unsafe.id), {}));
    const ssh = candidate('sequelace', { ...sample, UseSSH: true, sshHost: 'jump.example', sshUser: 'ssh', sshKeyLocation: '/example/not-read' });
    assert.deepEqual(ssh.requiredFiles, ['privateKey']);
    assert.throws(() => payloadFor(ssh, decision(ssh.id), {}));
    const key = candidate('tableplus', { ...sample, SSLMode: 'verify-full', SSLRootCert: '/example/ca.crt' });
    assert.deepEqual(key.requiredFiles, ['caCertificatePath']);
});

test('Apple XML exports keep ordered key pairs, groups and booleans, without loading remote DTDs', () => {
    const input = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<array>
    <dict>
        <key>ConnectionName</key>
        <string>Orders &amp; Sales</string>
        <key>Driver</key><string>MySQL</string>
        <key>DatabasePort</key><integer>3310</integer>
        <key>DatabaseHost</key><string>orders.example</string>
        <key>OverSSH</key><true/>
        <key>SSHHost</key><string>jump.example</string>
        <key>Data</key><data>AQID</data>
    </dict>
</array>
</plist>`;
    const [row] = parseSource('tableplus', input);
    assert.equal(row.name, 'Orders & Sales');
    assert.equal(row.type, 'mysql');
    assert.equal(row.port, 3310);
    assert.equal(row.ssh?.host, 'jump.example');
    assert.throws(() => parseSource('tableplus', input.replace('www.apple.com', 'unknown.example')));
});

test('DataGrip URL-only passwords require explicit file selection and an unchanged destination', async t => {
    const home = await mkdtemp(join(tmpdir(), 'dory-datagrip-'));
    t.after(() => rm(home, { recursive: true, force: true }));
    const env = { home, appData: home, localData: home, platform: 'darwin' };
    const folder = join(home, 'DataGripProjects', 'sample');
    const file = join(folder, '.idea', 'dataSources.xml');
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, project.replace('orders.example', 'reader:fixture%2Fonly@orders.example'));
    const saved: (string | undefined)[] = [];
    for (const [selected, include, edited] of [
        [undefined, true, false],
        [folder, true, false],
        [file, false, false],
        [file, true, true],
        [file, true, false],
    ] as const) {
        const [entry] = (await scan('datagrip', env, selected)).entries;
        assert.doesNotMatch(JSON.stringify(entry), /fixture/);
        const id = entry.preview.id;
        await saveBatch(
            new Map([[id, entry]]),
            [{ ...decision(id), edits: edited ? { host: 'other.example' } : {} }],
            include,
            {
                list: async () => [],
                create: async payload => {
                    saved.push(payload.identities[0].password);
                    return id;
                },
            },
            new Map(),
            () => false,
        );
    }
    assert.deepEqual(saved, [undefined, undefined, undefined, undefined, 'fixture/only']);
});

test('TablePlus connection-level Favorites do not replace the actual connections', () => {
    const metadata = { Favorites: { Tables: [{ name: 'Not a connection' }] }, isOverSSH: false, tLSMode: 0, TlsKeyPaths: ['', '', ''] };
    const rows = parseSource(
        'tableplus',
        JSON.stringify([
            { ...metadata, Driver: 'SQLite', ConnectionName: 'Local', DatabasePath: '/example/fixture.sqlite' },
            { ...sample, ...metadata, Driver: 'ClickHouse', DatabasePort: '8123' },
            { ...sample, ...metadata, ConnectionName: '' },
        ]),
    );
    assert.deepEqual(
        rows.map(row => row.type),
        ['sqlite', 'clickhouse', 'postgres'],
    );
    assert.equal(rows[2].name, 'orders.example:5432');
    assert.deepEqual(
        review(rows, {}, []).map(r => r.reason),
        ['files', undefined, undefined],
    );
    const [ssh, socket, cert] = parseSource(
        'tableplus',
        JSON.stringify({
            Favorites: [
                { ...sample, ...metadata, isOverSSH: true, isUsePrivateKey: true, ServerAddress: 'jump.example', ServerUser: 'ssh', ServerPort: 2222 },
                { ...sample, ...metadata, isUseSocket: true },
                { ...sample, ...metadata, TlsKeyPaths: ['unknown.pem'] },
            ],
        }),
    );
    assert.equal(ssh.host, sample.DatabaseHost);
    assert.equal(ssh.ssh?.host, 'jump.example');
    assert.equal(ssh.ssh?.port, 2222);
    assert.deepEqual(ssh.requiredFiles, ['privateKey']);
    assert.equal(socket.issue, 'security');
    assert.equal(cert.issue, 'security');
});

test('DBeaver ClickHouse host fields preserve HTTPS and avoid doubled ports', () => {
    const parse = (host: string, port: number, url: string, properties = {}) =>
        parseSource(
            'dbeaver',
            JSON.stringify({
                connections: { a: { provider: 'clickhouse', name: 'Analytics', configuration: { host, port, url, properties } } },
            }),
        )[0];
    const secure = parse('https://db.example', 8443, 'jdbc:clickhouse://https://db.example:8443');
    assert.equal(secure.host, 'db.example');
    assert.equal(secure.port, 8443);
    assert.equal(secure.database, '');
    assert.equal(secure.tls.mode, 'require');
    assert.equal(secure.issue, undefined);
    const plain = parse('db.example:8123', 8123, 'jdbc:clickhouse://db.example:8123');
    assert.equal(plain.host, 'db.example');
    assert.equal(plain.port, 8123);
    assert.equal(plain.issue, undefined);
    assert.equal(parse('db.example:8123', 8443, 'jdbc:clickhouse://db.example:8123').issue, 'security');
    assert.equal(parse('https://db.example', 8443, 'jdbc:clickhouse://db.example:8443', { ssl: false }).issue, 'security');
});

test('a DBeaver save preference does not establish that credentials are available', () => {
    const row = { provider: 'mysql', name: 'Example', 'save-password': true, configuration: { host: 'db.example', 'auth-model': 'native' } };
    const [saved, unknown, placeholder] = parseSource(
        'dbeaver',
        JSON.stringify({
            connections: {
                saved: row,
                unknown: { ...row, 'save-password': false },
                placeholder: { ...row, configuration: { ...row.configuration, 'auth-properties': { userName: '${user}', userPassword: '${password}' } } },
            },
        }),
    );
    assert.equal(saved.dbeaverAuth, 'saveEnabled');
    assert.equal(saved.username, '');
    assert.equal(review([saved], {}, [])[0].reason, 'required');
    assert.equal(unknown.dbeaverAuth, undefined);
    assert.equal(placeholder.username, '');
    assert.equal(placeholder.dbeaverAuth, 'saveEnabled');
});

test('only an explicitly selected native DBeaver preconfiguration can supply a password to an unchanged row', async t => {
    const home = await mkdtemp(join(tmpdir(), 'dory-preconfig-'));
    t.after(() => rm(home, { recursive: true, force: true }));
    const env = { home, appData: home, localData: home, platform: 'darwin' };
    const folder = join(home, 'Library', 'DBeaverData', 'workspace6', 'General', '.dbeaver');
    await mkdir(folder, { recursive: true });
    const file = join(folder, 'data-sources-example.json');
    const config = {
        provider: 'mysql',
        name: 'Example',
        configuration: { host: 'db.example', 'auth-model': 'native', 'auth-properties': { userName: 'reader', userPassword: 'fixture-only' } },
    };
    await writeFile(
        file,
        JSON.stringify({
            connections: {
                one: config,
                two: { ...config, configuration: { ...config.configuration, host: 'another.example', 'auth-properties': { userName: 'readonly', userPassword: 'other-fixture' } } },
            },
        }),
    );
    const received: (string | undefined)[] = [];
    for (const [selected, include, edited] of [
        [undefined, true, false],
        [folder, true, false],
        [file, false, false],
        [file, true, true],
        [file, true, false],
    ] as const) {
        const rows = (await scan('dbeaver', env, selected)).entries;
        assert.doesNotMatch(JSON.stringify(rows), /fixture-only|other-fixture/);
        const entry = rows[0],
            id = entry.preview.id;
        assert.equal(entry.preview.username, 'reader');
        assert.equal(entry.preview.dbeaverAuth, selected === file ? 'selectedFile' : 'preconfigured');
        const output = await saveBatch(
            new Map([[id, entry]]),
            [{ ...decision(id), edits: edited ? { host: 'other.example' } : {} }],
            include,
            {
                list: async () => [],
                create: async payload => {
                    received.push(payload.identities[0].password);
                    return 'fake';
                },
            },
            new Map(),
            () => false,
        );
        assert.doesNotMatch(JSON.stringify(output), /fixture-only|other-fixture/);
    }
    assert.deepEqual(received, [undefined, undefined, undefined, undefined, 'fixture-only']);
});
