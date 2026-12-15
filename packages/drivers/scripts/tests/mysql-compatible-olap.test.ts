import assert from 'node:assert/strict';
import test from 'node:test';
import { buildStoredConnectionConfig, buildTestConnectionConfig } from '../../src/config';
import { getDriver } from '../../src/core/registry';
import { isConnectionDriverType } from '../../src/core/registry/driver-types';
import { buildMySqlPoolConfig, resolveMysqlPort } from '../../src/database/mysql/runtime';
import { isDatabaseDriverType, registerDatabaseDrivers } from '../../src/database/register';
import { getTableMutationProfile } from '../../src/table-mutations';

registerDatabaseDrivers();

const identity = { id: 'reader', username: 'reader', password: 'test-only' };
const endpoint = { id: 'existing', host: 'fe.example.com', database: 'logs' };

for (const type of ['doris', 'starrocks'] as const) {
    test(type + ' registers a distinct read-capable MySQL protocol driver', async () => {
        assert.ok(isConnectionDriverType(type));
        assert.ok(isDatabaseDriverType(type));
        const Driver = await getDriver(type);
        assert.ok(Driver);
        const config = buildStoredConnectionConfig({ ...endpoint, type }, identity);
        const driver = new Driver(config);
        assert.equal(driver.config.type, type);
        assert.equal(driver.config.id, endpoint.id);
        assert.equal(resolveMysqlPort(config), 9030);
        assert.equal(buildMySqlPoolConfig(config).port, 9030);
        assert.ok(driver.capabilities.metadata?.getTableColumns);
        assert.ok(driver.capabilities.tableInfo?.preview);
        assert.equal(driver.capabilities.tableInfo?.rename, undefined);
        assert.equal(driver.capabilities.tableMutations, undefined);
        assert.equal(driver.capabilities.dataWriter, undefined);
        assert.equal(getTableMutationProfile(type), null);
        await driver.close();
    });

    test(type + ' test and saved connections preserve credentials, TLS, SSH and custom ports', () => {
        const connection = { ...endpoint, type, engine: 'mysql', port: 19030 };
        const ssh = { enabled: true, host: 'jump.example.com', username: 'ssh-user', port: 22 };
        const tls = { mode: 'verify-identity' };
        const saved = buildStoredConnectionConfig(connection, identity, ssh, tls);
        const draft = buildTestConnectionConfig({ connection, identity, ssh, tls });
        for (const config of [draft, saved]) {
            assert.equal(config.type, type);
            assert.equal(config.options?.ssh.host, ssh.host);
            assert.equal(resolveMysqlPort(config), 19030);
            const pool = buildMySqlPoolConfig(config, undefined, { host: '127.0.0.1', port: 23456 });
            assert.equal(pool.host, '127.0.0.1');
            assert.equal(pool.port, 23456);
            assert.equal(pool.database, endpoint.database);
            assert.equal(pool.user, identity.username);
            assert.equal(pool.password, identity.password);
            assert.ok(pool.ssl && typeof pool.ssl === 'object' && pool.ssl.rejectUnauthorized);
            assert.equal(pool.multipleStatements, false);
        }
    });
}

test('MySQL keeps its own type and capabilities even on port 9030', async () => {
    const config = buildStoredConnectionConfig({ ...endpoint, type: 'mysql', port: 9030 }, identity);
    assert.equal(config.type, 'mysql');
    assert.equal(resolveMysqlPort({ ...config, port: undefined }), 3306);
    assert.equal(resolveMysqlPort(config), 9030);
    const Driver = await getDriver(config.type);
    assert.ok(Driver);
    const driver = new Driver(config);
    assert.ok(driver.capabilities.dataWriter);
    assert.ok(driver.capabilities.tableMutations);
    await driver.close();
});
