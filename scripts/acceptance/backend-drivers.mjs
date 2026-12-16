// Release checks use dedicated Docker containers bound to random loopback ports.
// node scripts/acceptance/backend-drivers.mjs [clickhouse|doris|starrocks]
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

const services = {
    clickhouse: {
        image: 'clickhouse/clickstack-local@sha256:d491739ed02217e736d509094b28dc001842adacb4de2b654c2cc83fe31662aa',
        port: '8123',
        flags: ['--user', 'clickhouse', '--entrypoint', 'clickhouse', '-e', 'CLICKHOUSE_LOG_LEVEL=error'],
        command: ['server', '--config-file=/etc/clickhouse-server/config.xml'],
    },
    doris: { image: 'apache/doris@sha256:4f8ae854f4d282710013f11705c8c867c2086d22df3ea3e4c6160ef0a3363813', port: '9030' },
    starrocks: { image: 'starrocks/allin1-ubuntu@sha256:70cebd049fbdc9b557b233841f51131b24f30ede0c3682122ee7a1dc69a2506d', port: '9030' },
};
const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8' }).trim();

async function ready(id, engine, port) {
    try {
        if (engine === 'clickhouse') return (await fetch('http://127.0.0.1:' + port + '/ping', { signal: AbortSignal.timeout(3000) })).ok;
        // The FE may accept queries before its BE can allocate a single
        // replica. Parsing columns avoids matching a "true" nested in JSON.
        const [header, ...rows] = execFileSync('docker', ['exec', id, 'mysql', '-uroot', '-h127.0.0.1', '-P9030', '-Be', 'SHOW BACKENDS'], {
            stdio: ['ignore', 'pipe', 'ignore'],
            encoding: 'utf8',
            timeout: 5000,
        })
            .trim()
            .split('\n');
        const columns = header.split('\t');
        const alive = columns.indexOf('Alive');
        const total = columns.indexOf('TotalCapacity');
        return rows.some(row => {
            const fields = row.split('\t');
            return fields[alive]?.toLowerCase() === 'true' && Number.parseFloat(fields[total]) > 0;
        });
    } catch {
        return false;
    }
}

for (const engine of process.argv.length > 2 ? process.argv.slice(2) : Object.keys(services)) {
    assert(Object.hasOwn(services, engine), 'Unknown engine');
    const { image, port, flags = [], command = [] } = services[engine];
    const id = docker('run', '--rm', '-d', '-p', '127.0.0.1::' + port, ...flags, image, ...command);
    assert.match(id, /^[0-9a-f]{64}$/);
    try {
        const address = docker('port', id, port + '/tcp');
        assert.match(address, /^127\.0\.0\.1:[0-9]+$/);
        const mapped = address.split(':')[1];
        const deadline = Date.now() + 240000;
        while (!(await ready(id, engine, mapped))) {
            assert(Date.now() < deadline, engine + ' did not report a usable backend in four minutes');
            await delay(2000);
        }
        const env = { ...process.env };
        for (const name of Object.keys(services)) delete env['DORY_DISCOVER_' + name.toUpperCase() + '_PORT'];
        env['DORY_DISCOVER_' + engine.toUpperCase() + '_PORT'] = mapped;
        execFileSync('yarn', ['workspace', '@dory/drivers', 'test:connection-app'], { env, stdio: 'inherit' });
        if (env.DORY_DISCOVER_ARCHIVE) execFileSync(process.execPath, ['--import', 'tsx', 'scripts/acceptance/backend-discover.mjs'], { env, stdio: 'inherit' });
    } finally {
        docker('stop', id);
    }
}
