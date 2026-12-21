import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer as createHttpServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ssh2 from 'ssh2';

export const sqlUser = 'test_sql';
export const sqlPassword = 'fixture_only';
const bastionUser = 'test_ssh';
const bastionPassword = 'fixture_bastion';

export async function startTransportFixture(handler) {
    const scratch = await mkdtemp(join(tmpdir(), 'databend-transport-'));
    function openssl(...args) {
        execFileSync('openssl', args, { cwd: scratch, stdio: 'ignore' });
    }
    let pem;
    try {
        openssl('req', '-new', '-x509', '-nodes', '-newkey', 'rsa:2048', '-out', 'ca.pem', '-keyout', 'ca.key', '-days', '2', '-subj', '/CN=Test Databend CA');
        for (const [label, name, extension] of [
            ['server', 'bend.fixture.invalid', 'subjectAltName=DNS:bend.fixture.invalid,IP:127.0.0.1'],
            ['client', 'databend test client', 'extendedKeyUsage=clientAuth'],
        ]) {
            openssl('req', '-nodes', '-new', '-newkey', 'rsa:2048', '-out', label + '.csr', '-keyout', label + '.key', '-subj', '/CN=' + name);
            // Copy the request extension using an explicit signing config for macOS LibreSSL and Linux OpenSSL.
            await writeFile(join(scratch, label + '.cnf'), extension + '\n');
            openssl(
                'x509',
                '-req',
                '-in',
                label + '.csr',
                '-CA',
                'ca.pem',
                '-CAkey',
                'ca.key',
                '-CAcreateserial',
                '-out',
                label + '.pem',
                '-days',
                '2',
                '-extfile',
                label + '.cnf',
            );
        }
        const [ca, server, serverKey, client, clientKey] = await Promise.all(
            ['ca.pem', 'server.pem', 'server.key', 'client.pem', 'client.key'].map(name => readFile(join(scratch, name), 'utf8')),
        );
        pem = { ca, server, serverKey, client, clientKey };
    } finally {
        await rm(scratch, { recursive: true, force: true });
    }

    const requests = [];
    const respond = async (request, response) => {
        const authorization = 'Basic ' + Buffer.from(sqlUser + ':' + sqlPassword).toString('base64');
        if (request.headers.authorization !== authorization) {
            response.writeHead(401).end();
            return;
        }
        if (/^\/v1\/query\/fixture\/(final|kill)$/.test(request.url ?? '')) {
            response.writeHead(200).end('{}');
            return;
        }
        const parts = [];
        for await (const chunk of request) parts.push(chunk);
        const { sql } = JSON.parse(Buffer.concat(parts).toString());
        requests.push(sql);
        const probe = sql.includes('Nullable(String)');
        const schema = probe ? ['first', 'sql_null', 'literal'].map(name => ({ name, type: 'String' })) : [{ name: 'verified', type: 'String' }];
        const data = probe ? [['1', null, 'NULL']] : [['transport-works']];
        response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ id: 'fixture', state: 'Succeeded', schema, data }));
    };
    const http = createHttpServer(respond);
    const https = createHttpsServer({ cert: pem.server, key: pem.serverKey }, respond);
    const mutual = createHttpsServer({ cert: pem.server, key: pem.serverKey, ca: pem.ca, requestCert: true, rejectUnauthorized: true }, handler ?? respond);
    const servers = [http, https, mutual];
    await Promise.all(
        servers.map(async server => {
            server.listen(0, '127.0.0.1');
            await once(server, 'listening');
        }),
    );
    const [httpPort, httpsPort, mutualPort] = servers.map(server => server.address().port);

    const hostKeys = ssh2.utils.generateKeyPairSync('ed25519');
    const userKeys = ssh2.utils.generateKeyPairSync('ed25519');
    const authorized = ssh2.utils.parseKey(userKeys.public);
    if (authorized instanceof Error || Array.isArray(authorized)) throw Error('Invalid fixture public key');
    const channels = [];
    const clients = new Set();
    const bastion = new ssh2.Server({ hostKeys: [hostKeys.private] }, client => {
        clients.add(client);
        client.once('close', () => clients.delete(client));
        client.on('error', () => {});
        client.on('authentication', context => {
            if (context.username !== bastionUser) return context.reject();
            if (context.method === 'password' && context.password === bastionPassword) return context.accept();
            if (context.method === 'publickey' && context.key.data.equals(authorized.getPublicSSH())) {
                if (!context.signature || authorized.verify(context.blob, context.signature, context.hashAlgo) === true) return context.accept();
            }
            context.reject(['password', 'publickey']);
        });
        client.on('tcpip', (accept, reject, target) => {
            if (![httpPort, httpsPort, mutualPort].includes(target.destPort)) {
                reject();
                return;
            }
            channels.push(target.destIP);
            const channel = accept();
            const upstream = connect(target.destPort, '127.0.0.1');
            channel.on('error', () => upstream.destroy());
            upstream.on('error', () => channel.destroy());
            channel.once('close', () => upstream.destroy());
            upstream.once('close', () => channel.destroy());
            channel.pipe(upstream).pipe(channel);
        });
    });
    bastion.listen(0, '127.0.0.1');
    await once(bastion, 'listening');
    const hostKey = ssh2.utils.parseKey(hostKeys.public);
    if (hostKey instanceof Error || Array.isArray(hostKey)) throw Error('Invalid fixture host key');
    const sshFingerprint = 'SHA256:' + createHash('sha256').update(hostKey.getPublicSSH()).digest('base64').replace(/=$/, '');

    return {
        httpPort,
        httpsPort,
        mutualPort,
        requests,
        channels,
        ca: pem.ca,
        clientCertificate: pem.client,
        clientKey: pem.clientKey,
        ssh: {
            sshTunnel: 'SSH',
            sshHost: '127.0.0.1',
            sshPort: String(bastion.address().port),
            sshUsername: bastionUser,
            sshFingerprint,
        },
        bastionPassword,
        bastionPrivateKey: userKeys.private,
        async close() {
            for (const client of clients) client.end();
            await Promise.all([
                ...servers.map(
                    server =>
                        new Promise(resolve => {
                            server.close(() => resolve());
                            server.closeAllConnections();
                        }),
                ),
                new Promise(resolve => bastion.close(() => resolve())),
            ]);
        },
    };
}
