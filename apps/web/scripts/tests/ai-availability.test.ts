import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { NextRequest } from 'next/server';
import type { DBService } from '@dory/database';
import type { OrganizationAiProviderResolved } from '@dory/database/postgres/impl/organization-ai-providers';
import { getOrganizationPermissionMap } from '@dory/shared/types/organization';

const require = createRequire(import.meta.url);
const serverOnly = require.resolve('server-only');
require.cache[serverOnly] = { id: serverOnly, filename: serverOnly, loaded: true, exports: {} } as NodeJS.Module;
Object.assign(process.env, { DORY_RUNTIME: 'web', DORY_AI_PROVIDER: 'openai', DORY_AI_API_KEY: '', DORY_LICENSE: 'oss' });
const { resolveAiAvailability } = await import('../../lib/server/ai-availability');
const { PostgresOrganizationAiProvidersRepository } = await import('@dory/database/postgres/impl/organization-ai-providers');

const provider: OrganizationAiProviderResolved = {
    id: 'configured',
    provider: 'openai-compatible',
    organizationId: 'org',
    model: 'local-model',
    baseUrl: 'http://localhost:11434/v1',
    apiKey: null,
    hasKey: false,
    keyHint: null,
    enabled: true,
    isDefault: true,
    createdAt: null,
    updatedAt: null,
};

function fixture(t: import('node:test').TestContext, rows: OrganizationAiProviderResolved[] = []) {
    const organizationAiProviders = new PostgresOrganizationAiProvidersRepository();
    t.mock.method(organizationAiProviders, 'getDefaultResolved', async () => rows.find(row => row.isDefault) ?? null);
    t.mock.method(organizationAiProviders, 'list', async () => rows);
    t.mock.method(organizationAiProviders, 'listWorkModelLists', async () => []);
    t.mock.method(organizationAiProviders, 'getWorkModels', async () => undefined);
    return {
        req: new NextRequest('https://dory.test/api/ai/availability'),
        db: { organizationAiProviders } as DBService,
        organizationId: 'org',
        access: { userId: 'u', organizationId: 'org', source: 'local', isMember: true, role: 'owner', organization: null, permissions: getOrganizationPermissionMap('owner') },
        anonymous: false,
        purpose: 'default',
    } as const;
}

test('missing self-hosted model only offers settings to eligible members', async t => {
    const context = fixture(t);
    assert.deepEqual(await resolveAiAvailability(context), { status: 'missing', canManage: true });
    const access = { ...context.access, permissions: getOrganizationPermissionMap('member') };
    assert.deepEqual(await resolveAiAvailability({ ...context, access }), { status: 'missing', canManage: false });
    assert.deepEqual(await resolveAiAvailability({ ...context, anonymous: true }), { status: 'missing', canManage: false });
});

test('deployment and workspace providers are recognized without sending a prompt or returning provider details', async t => {
    const network = t.mock.method(globalThis, 'fetch', async () => {
        throw new Error('unexpected network call');
    });
    const context = fixture(t, [provider]);
    for (const purpose of ['default', 'workspace-analysis', 'work'] as const) {
        assert.deepEqual(await resolveAiAvailability({ ...context, purpose }), { status: 'ready', canManage: true });
    }
    process.env.DORY_AI_API_KEY = 'private-placeholder';
    try {
        assert.deepEqual(await resolveAiAvailability(fixture(t)), { status: 'ready', canManage: true });
    } finally {
        process.env.DORY_AI_API_KEY = '';
    }
    assert.equal(network.mock.callCount(), 0);
});

test('a saved Work selection may run even if the workspace has no default', async t => {
    const context = fixture(t, [{ ...provider, isDefault: false }]);
    assert.equal((await resolveAiAvailability(context)).status, 'missing');
    assert.equal((await resolveAiAvailability({ ...context, purpose: 'work' })).status, 'unknown');
    assert.equal((await resolveAiAvailability({ ...fixture(t), purpose: 'work' })).status, 'missing');
});

test('a failed availability lookup does not trigger setup or expose the error', async t => {
    const context = fixture(t);
    t.mock.method(context.db.organizationAiProviders, 'getDefaultResolved', async () => {
        throw new Error('network unreachable');
    });
    assert.deepEqual(await resolveAiAvailability(context), { status: 'unknown', canManage: true });
});
