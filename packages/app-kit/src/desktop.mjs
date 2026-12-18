import { createServer } from 'node:net';
import { chmod, lstat, mkdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { MAX_MESSAGE } from '@getdory/app-protocol';
import { serializeArtifact } from './execution.mjs';
import { launchDriver, sampleDirectory } from './driver.mjs';
import { issue, text } from './i18n.mjs';

export async function socketDirectory() {
    const base = '/tmp/dory-app-' + process.getuid();
    await mkdir(base, { recursive: true, mode: 0o700 });
    const current = await lstat(base);
    if (!current.isDirectory() || current.uid !== process.getuid() || (current.mode & 0o777) !== 0o700) throw issue('SOCKET_PERMISSIONS');
    return base;
}

export async function pair({ root, directory, remoteConfig, scheme, snapshot, onStop, onBrowser, output }) {
    if (!/^[a-z][a-z0-9-]*$/.test(scheme)) throw issue('INVALID_SCHEME');
    const session = randomUUID();
    const socketPath = (await socketDirectory()) + '/' + session + '.sock';
    const drivers = new Map();
    // Views reopen the driver. Keep the selected mode only for this approval.
    const initialMode = directory === sampleDirectory(root) ? 'sample' : 'live';
    const development = { mode: initialMode, sampleDirectory: sampleDirectory(root) };
    let peer,
        accepted = false,
        closed = false;

    function send(data) {
        if (!peer?.writable) return;
        if (peer.writableLength > 64 * 1024 * 1024) return peer.destroy();
        const wire = data.type === 'build' && data.backend ? { ...data, backend: serializeArtifact(data.backend) } : data;
        peer.write(JSON.stringify(wire) + '\n');
    }
    function reset() {
        for (const driver of drivers.values()) driver.close();
        drivers.clear();
    }
    function revoke() {
        accepted = false;
        development.mode = initialMode;
        reset();
    }
    function restart() {
        if (!accepted) return;
        reset();
        send({ type: 'driverChanged' });
    }
    async function receive(message) {
        const { type, method, params, requestId, sessionId = 'default' } = message;
        if (type === 'stop') return onStop();
        if (type === 'accepted') {
            accepted = true;
            output?.log(output.t('connected'));
            output?.emit('connected', { target: 'desktop' });
            return;
        }
        if (!accepted) return;
        if (type === 'browser') return onBrowser();
        if (type === 'restartDriver') return restart();
        if (type !== 'driver' || typeof requestId !== 'string') return;
        const { manifest } = snapshot();
        try {
            if (manifest.type !== 'datasource') throw Error('FORBIDDEN');
            let driver = drivers.get(sessionId);
            if (method === 'close') {
                drivers.delete(sessionId);
                driver?.close();
                send({ type: 'result', requestId });
                return;
            }
            if (!driver) {
                if (!['hello', 'open', 'test'].includes(method)) throw Error('SESSION_CLOSED');
                if (drivers.size >= 8) throw Error('APP_BUSY');
                output?.log(output.t('driver'));
                driver = launchDriver(
                    root,
                    manifest.driver,
                    directory,
                    () => {
                        drivers.delete(sessionId);
                        const message = output?.report(issue('DRIVER_EXITED'), undefined, true) ?? text('en', 'DRIVER_EXITED');
                        send({ type: 'error', message });
                    },
                    remoteConfig,
                    development,
                );
                drivers.set(sessionId, driver);
            }
            const result = await driver.request(method, params, requestId, message.context);
            send({ type: 'result', requestId, result });
        } catch (error) {
            send({ type: 'result', requestId, error: error.message });
        }
    }
    const server = createServer(socket => {
        socket.setEncoding('utf8');
        socket.setTimeout(5000, () => socket.destroy());
        socket.on('error', () => socket.destroy());
        let buffer = '';
        socket.on('data', chunk => {
            buffer += chunk;
            if (Buffer.byteLength(buffer) > MAX_MESSAGE * 2) return socket.destroy();
            for (;;) {
                const end = buffer.indexOf('\n');
                if (end === -1) return;
                let message;
                try {
                    message = JSON.parse(buffer.slice(0, end));
                    if (!message || typeof message !== 'object') throw Error('Invalid message');
                } catch {
                    return socket.destroy();
                }
                buffer = buffer.slice(end + 1);
                if (peer === socket) void receive(message).catch(error => output?.report(error, undefined, true));
                else {
                    if (peer || message.type !== 'connect' || message.protocol !== 1 || message.session !== session) return socket.destroy();
                    peer = socket;
                    socket.setTimeout(0);
                    socket.on('close', () => {
                        if (!closed) onStop();
                    });
                    server.close();
                    send({ ...snapshot(), update: undefined });
                }
            }
        });
    });
    server.listen(socketPath);
    await once(server, 'listening');
    try {
        await chmod(socketPath, 0o600);
    } catch (error) {
        close();
        throw error;
    }
    function close() {
        closed = true;
        server.close();
        peer?.destroy();
        revoke();
    }
    return { url: scheme + '://app-dev?session=' + session, close, send, reset, restart, revoke };
}
