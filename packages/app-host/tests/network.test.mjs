import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { getCACertificates, setDefaultCACertificates } from 'node:tls';

import { DriverRuntime } from '../src/runtime/index.ts';
import { openNetwork } from '../src/runtime/network.ts';
import { sqlPassword, sqlUser, startTransportFixture } from './fixtures/network.mjs';

test('remote network honors TLS identity and SSH host keys across test and SQL requests', async t => {
    const fixture = await startTransportFixture();
    t.after(() => fixture.close());
    const signal = new AbortController().signal;
    const https = 'https://127.0.0.1:' + fixture.httpsPort;
    const http = 'http://bend.fixture.invalid:' + fixture.httpPort;
    const mTLS = 'https://bend.fixture.invalid:' + fixture.mutualPort;
    const ssh = {
        host: fixture.ssh.sshHost,
        port: Number(fixture.ssh.sshPort),
        username: fixture.ssh.sshUsername,
        fingerprint: fixture.ssh.sshFingerprint,
    };
    const send = async (origin, settings) => {
        const network = await openNetwork(origin, settings, signal);
        try {
            const status = await network.fetch(origin + '/v1/query', {
                method: 'POST',
                headers: { Authorization: 'Basic ' + Buffer.from(sqlUser + ':' + sqlPassword).toString('base64') },
                body: JSON.stringify({ sql: 'SELECT 1' }),
            });
            assert.equal(status.status, 200);
            return (await status.json()).data[0][0];
        } finally {
            await network.close();
        }
    };

    await assert.rejects(send(http, { tls: {} }), /TLS_FAILED/);
    await assert.rejects(send(https), /TLS_FAILED/);
    assert.equal(await send(https, { tls: { caCertificateContent: fixture.ca } }), 'transport-works');
    await assert.rejects(send(https), /TLS_FAILED/);
    assert.equal(await send(http, { ssh: { ...ssh, authMethod: 'password', password: fixture.bastionPassword } }), 'transport-works');

    const settings = {
        ssh: { ...ssh, authMethod: 'private_key', privateKey: fixture.bastionPrivateKey },
        tls: {
            caCertificateContent: fixture.ca,
            clientCertificateContent: fixture.clientCertificate,
            clientPrivateKeyContent: fixture.clientKey,
        },
    };
    assert.equal(await send(mTLS, settings), 'transport-works');
    await assert.rejects(send(mTLS.replace('bend.fixture.invalid', 'different.fixture.invalid'), settings), /TLS_FAILED/);
    await assert.rejects(send(mTLS, { ...settings, tls: { caCertificateContent: fixture.ca } }));
    const channels = fixture.channels.length;
    await assert.rejects(send(mTLS, { ...settings, ssh: { ...settings.ssh, fingerprint: 'SHA256:' + 'A'.repeat(43) } }), /AUTH_FAILED/);
    assert.equal(fixture.channels.length, channels);
    assert.ok(fixture.channels.includes('bend.fixture.invalid'));

    await assert.rejects(send('https://bend.fixture.invalid:1', settings));

    const defaultCAs = getCACertificates('default');
    setDefaultCACertificates([...defaultCAs, fixture.ca]);
    try {
        assert.equal(await send(https), 'transport-works');
    } finally {
        setDefaultCACertificates(defaultCAs);
    }

    const network = await openNetwork(https, { tls: { caCertificateContent: fixture.ca } }, signal);
    try {
        await assert.rejects(network.fetch('http://127.0.0.1:' + fixture.httpPort + '/v1/query'), /INVALID_REQUEST/);
    } finally {
        await network.close();
    }
});

test('the packaged driver runtime provides a managed SSH connection to a remote plugin', async t => {
    const fixture = await startTransportFixture();
    const root = await mkdtemp(join(await realpath(tmpdir()), 'bundled-app-network-'));
    const bootstrap = new URL('../../../apps/web/dist-scripts/app-host/driver.mjs', import.meta.url);
    const runtime = new DriverRuntime(
        () => {},
        (_root, entry) => {
            const child = fork(bootstrap, [entry], { cwd: root, env: {}, execArgv: [], stdio: ['ignore', 'ignore', 'ignore', 'ipc'], serialization: 'advanced' });
            return {
                pid: child.pid,
                once: (event, callback) => child.once(event === 'exit' ? 'close' : event, callback),
                on: (event, callback) => child.on(event, callback),
                postMessage: request => child.send(request),
                kill: () => child.kill(),
            };
        },
    );
    t.after(async () => {
        await runtime.stop();
        await fixture.close();
        await rm(root, { recursive: true, force: true });
    });
    const manifest = JSON.parse(await readFile(new URL('../../../tests/fixtures/apps/memory/dory.composed.manifest.json', import.meta.url), 'utf8'));
    manifest.apiVersion = 2;
    manifest.driver = {
        ...manifest.driver,
        capabilities: [],
        methods: [],
        httpEndpoint: 'endpoint',
        fields: [{ key: 'endpoint', kind: 'text', label: 'Endpoint', required: true }],
    };
    await mkdir(join(root, 'driver'));
    await writeFile(
        join(root, manifest.driver.entry),
        `
        exports.hello = () => ({ protocolVersion: 1, capabilities: [], methods: [] });
        exports.test = async (config, signal, network) => {
            if ('network' in config) throw Error('INVALID_REQUEST');
            const response = await network.fetch(config.remote.endpoint + '/v1/query', {
                method: 'POST',
                signal,
                headers: { Authorization: 'Basic ${Buffer.from(sqlUser + ':' + sqlPassword).toString('base64')}' },
                body: JSON.stringify({ sql: 'SELECT 1' })
            });
            if (!response.ok) throw Error('AUTH_FAILED');
            await response.body.cancel();
        };
        exports.open = () => {};
    `,
    );
    await runtime.test(root, manifest, {
        remote: { endpoint: 'https://bend.fixture.invalid:' + fixture.mutualPort },
        network: {
            ssh: {
                host: fixture.ssh.sshHost,
                port: Number(fixture.ssh.sshPort),
                username: fixture.ssh.sshUsername,
                fingerprint: fixture.ssh.sshFingerprint,
                authMethod: 'password',
                password: fixture.bastionPassword,
            },
            tls: { caCertificateContent: fixture.ca, clientCertificateContent: fixture.clientCertificate, clientPrivateKeyContent: fixture.clientKey },
        },
    });
    assert.deepEqual(fixture.channels, ['bend.fixture.invalid']);
    assert.deepEqual(fixture.requests, ['SELECT 1']);
});
