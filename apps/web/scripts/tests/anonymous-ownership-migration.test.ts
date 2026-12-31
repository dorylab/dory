import assert from 'node:assert/strict';
import test from 'node:test';
import { getTableColumns } from 'drizzle-orm';
import { schema } from '@dory/database/postgres/schemas';
import {
    anonymousOwnershipMigrations,
    anonymousOwnershipNoMigratePolicies,
    getAnonymousOwnershipTablePolicies,
} from '@dory/database/postgres/impl/organization/anonymous-resource-merge';

const ownershipColumnNames = new Set(['organizationId', 'userId', 'createdByUserId']);

function getOwnershipScopedSchemaTables() {
    return Object.entries(schema)
        .filter(([, table]) => {
            try {
                const columns = Object.keys(getTableColumns(table as any));
                return columns.some(column => ownershipColumnNames.has(column));
            } catch {
                return false;
            }
        })
        .map(([tableName]) => tableName)
        .sort();
}

test('anonymous ownership policies cover every ownership-scoped schema table exactly once', () => {
    const ownershipScopedTables = getOwnershipScopedSchemaTables();
    const policies = getAnonymousOwnershipTablePolicies();
    const policyTables = policies.map(policy => policy.table).sort();
    const duplicateTables = policyTables.filter((table, index) => table === policyTables[index - 1]);

    assert.deepEqual(duplicateTables, []);
    assert.deepEqual(policyTables, ownershipScopedTables);
    for (const policy of policies) {
        if (policy.strategy === 'migrate') assert.ok(policy.migrationId, policy.table);
        else assert.ok(policy.reason?.trim(), policy.table);
    }
});

test('anonymous ownership registry keeps audit and ai usage tables explicit no-migrate', () => {
    const policyByTable = new Map(getAnonymousOwnershipTablePolicies().map(policy => [policy.table, policy]));

    assert.equal(policyByTable.get('queryAudit')?.strategy, 'no-migrate');
    assert.equal(policyByTable.get('aiUsageEvents')?.strategy, 'no-migrate');
    assert.equal(policyByTable.get('aiUsageTraces')?.strategy, 'no-migrate');
});

test('linking a guest never transfers app state, grants or data source policies to another workspace', () => {
    const policyByTable = new Map(getAnonymousOwnershipTablePolicies().map(policy => [policy.table, policy]));
    for (const table of [
        'appBackendAudit',
        'appBackendBindings',
        'appBackendDocuments',
        'appBackendGrants',
        'appBackendPolicy',
        'appConnections',
        'appDirectories',
        'appViewStates',
        'knowledgeAppSources',
        'knowledgeMemoryClaims',
        'connectionAppViews',
        'connectionAppViewStates',
        'roleSourcePolicies',
        'sourceAccessTags',
    ]) {
        assert.equal(policyByTable.get(table)?.strategy, 'retain-source', table);
    }
});

test('anonymous ownership migrations only cover business resources', () => {
    const migrationTableSet = new Set(anonymousOwnershipMigrations.flatMap(migration => migration.tables));
    const noMigrateTableSet = new Set(anonymousOwnershipNoMigratePolicies.map(policy => policy.table));

    assert.deepEqual([...migrationTableSet].sort(), [
        'chatMessages',
        'chatSessionState',
        'chatSessions',
        'connectionIdentities',
        'connections',
        'knowledgeCandidates',
        'knowledgeMemories',
        'knowledgeObjectBindings',
        'knowledgeObjectMemories',
        'savedQueries',
        'savedQueryCollections',
        'savedQueryFolders',
        'syncOperations',
        'tabs',
    ]);
    assert.deepEqual([...noMigrateTableSet].sort(), [
        'account',
        'aiUsageEvents',
        'aiUsageTraces',
        'demoInstallations',
        'invitation',
        'organizationMembers',
        'organizationRole',
        'queryAudit',
        'querySaveRequests',
        'session',
    ]);
});
