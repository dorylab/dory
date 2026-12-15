import assert from 'node:assert/strict';
import test from 'node:test';
import { buildQueryTableSql } from '@/app/(app)/[organization]/[connectionId]/sql-console/table-action-sql';
import { getSidebarConfig } from '@/app/(app)/[organization]/components/sql-console-sidebar/sidebar-config';
import { getDatabaseTypeMeta } from '@/app/(app)/[organization]/connections/components/database-type-icon';
import { CONNECTION_TYPE_OPTIONS, getConnectionDriver } from '@/app/(app)/[organization]/connections/components/forms/connection/drivers';
import { parseConnectionUrl } from '@/app/(app)/[organization]/connections/components/forms/connection/drivers/connection-url';
import { normalizeTlsForForm, normalizeTlsForSubmit, TLS_SUPPORTED_CONNECTION_TYPES } from '@/app/(app)/[organization]/connections/components/forms/tls/utils';
import { ConnectionDialogFormSchema } from '@/app/(app)/[organization]/connections/form-schema';
import { getDriverCapabilities } from '@/lib/explorer/capabilities';
import { getSqlDialectConfigForConnectionType } from '@/lib/sql/sql-dialect';

for (const [type, label] of [
    ['doris', 'Apache Doris'],
    ['starrocks', 'StarRocks'],
] as const) {
    test(label + ' is selectable and supports connection URL, TLS, schema validation and submission', () => {
        const driver = getConnectionDriver(type);
        assert.equal(CONNECTION_TYPE_OPTIONS.find(option => option.value === type)?.label, label);
        assert.equal(getDatabaseTypeMeta(type).label, label);
        assert.ok(getDatabaseTypeMeta(type).src);
        const defaults = driver.createDefaults();
        assert.equal(defaults.type, type);
        assert.equal(defaults.port, 9030);
        assert.equal(parseConnectionUrl(type, type + '://fe:19030/db')?.connection.port, 19030);
        assert.equal(parseConnectionUrl(type, 'postgres://fe/db'), null);
        const parsed = parseConnectionUrl(type, 'mysql://reader:p%40ss@fe/db?ssl-mode=VERIFY_IDENTITY');
        assert.ok(parsed);
        assert.equal(parsed.connection.port, 9030);
        assert.deepEqual(parsed.identity, { username: 'reader', password: 'p@ss' });
        assert.equal(parsed.tlsMode, 'verify-identity');
        assert.ok(TLS_SUPPORTED_CONNECTION_TYPES.has(type));
        const values = ConnectionDialogFormSchema.parse({
            connection: { ...defaults, ...parsed.connection, name: label },
            identity: parsed.identity,
            ssh: { enabled: true, host: 'jump', port: 22, username: 'tunnel' },
            tls: { mode: parsed.tlsMode, serverName: 'fe' },
        });
        const submitted = driver.normalizeForSubmit(values.connection);
        assert.equal(submitted.type, type);
        assert.equal(submitted.engine, type);
        assert.equal(submitted.port, 9030);
        assert.equal(submitted.host, 'fe');
        assert.equal(submitted.database, 'db');
        assert.equal(values.ssh.username, 'tunnel');
        assert.equal(normalizeTlsForSubmit(type, values.tls)?.mode, 'verify-identity');
    });

    test(label + ' accepts an explicit relabel of a stored MySQL connection without resetting its endpoint', () => {
        const stored = { id: 'original', type: 'mysql', engine: 'mysql', name: 'Analytics', host: 'fe', port: 19030, database: 'events', options: '{"ssl":true,"timezone":"Z"}' };
        const draft = getConnectionDriver('mysql').normalizeForForm(stored);
        const submitted = getConnectionDriver(type).normalizeForSubmit({ ...draft, type });
        assert.deepEqual(JSON.parse(submitted.options), JSON.parse(stored.options));
        assert.equal(submitted.id, stored.id);
        assert.equal(submitted.type, type);
        assert.equal(submitted.engine, type);
        assert.equal(submitted.database, stored.database);
        assert.equal(submitted.port, stored.port);
        assert.equal(normalizeTlsForForm(submitted, null).mode, 'require');
        const tls = normalizeTlsForForm(stored, { mode: 'verify-ca', hasCaCertificateContent: true });
        assert.equal(normalizeTlsForSubmit(type, tls)?.caCertificateContent, undefined);
    });

    test(label + ' stays distinct in Explorer and uses MySQL-compatible SQL quoting', () => {
        assert.equal(getSidebarConfig(type).dialect, type);
        assert.equal(getDriverCapabilities(type).driver, type);
        assert.equal(getSqlDialectConfigForConnectionType(type).dialect, 'mysql');
        assert.match(buildQueryTableSql({ connectionType: type, database: 'logs', tableName: 'group' }), /FROM `logs`\.`group`/);
    });
}

test('normal MySQL stays selected even when using the analytic engines’ default port', () => {
    const driver = getConnectionDriver('mysql');
    assert.equal(driver.createDefaults().port, 3306);
    assert.equal(driver.normalizeForSubmit({ host: 'fe', port: 9030 }).type, 'mysql');
    assert.equal(parseConnectionUrl('mysql', 'doris://fe/db'), null);
    assert.equal(parseConnectionUrl('mysql', 'starrocks://fe/db'), null);
});
