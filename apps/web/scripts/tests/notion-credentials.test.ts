import assert from 'node:assert/strict';
import test, { afterEach, beforeEach } from 'node:test';

import type { DBService } from '@dory/database';
import { decrypt, encrypt } from '@dory/web-utils/crypto';
import { NotionApiError } from '../../lib/server/notion-client';
import { assertNotionAdmin, notionConfigured, saveNotionToken, withNotionAccess } from '../../lib/server/notion-credentials';

const input = { organizationId: 'org', token: 'ntn_test_private' };
const workspace = { workspaceId: 'e812b832-53ec-4ad8-b9d2-4a2a29889d2d', workspaceName: 'Data team' };
const credential = { id: 'credential', ...workspace, status: 'active' as const, version: 4 };
const initial = { DORY_RUNTIME: process.env.DORY_RUNTIME, DS_SECRET_KEY: process.env.DS_SECRET_KEY };

beforeEach(() => {
    process.env.DORY_RUNTIME = 'web';
    process.env.DS_SECRET_KEY = Buffer.alloc(32, 7).toString('base64');
});

afterEach(() => {
    for (const [key, value] of Object.entries(initial)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
    }
});

function store(notion: Partial<DBService['knowledge']['notion']>) {
    return { knowledge: { notion } } as Pick<DBService, 'knowledge'>;
}

test('Notion requires knowledge management and a persistent key on Desktop, Web and Docker', async () => {
    assert.throws(() => assertNotionAdmin({ access: { permissions: { knowledge: { manage: false } } } }), { status: 403 });
    assertNotionAdmin({ access: { permissions: { knowledge: { manage: true } } } });
    for (const runtime of ['desktop', 'web', 'docker']) {
        process.env.DORY_RUNTIME = runtime;
        assert.equal(notionConfigured(), true);
    }
    process.env.DORY_RUNTIME = 'headless';
    assert.equal(notionConfigured(), false);
    process.env.DORY_RUNTIME = 'web';
    process.env.DS_SECRET_KEY = Buffer.alloc(31).toString('base64');
    assert.equal(notionConfigured(), false);
    delete process.env.DS_SECRET_KEY;
    await assert.rejects(saveNotionToken(store({}), input), /persistent/);
    await assert.rejects(
        withNotionAccess(store({}), input.organizationId, credential.id, async () => null),
        /persistent/,
    );
});

test('Notion verifies the bot before encrypting a token and forwards the expected version for a replacement', async () => {
    const replacement = { id: credential.id, version: credential.version - 1 };
    let encrypted = '';
    const db = store({
        saveCredential: async values => {
            const { tokenEncrypted, ...metadata } = values;
            encrypted = tokenEncrypted;
            assert.deepEqual(metadata, { ...workspace, organizationId: input.organizationId, replacement });
            return credential;
        },
    });
    const result = await saveNotionToken(
        db,
        { ...input, replacement },
        {
            fetch: async (url, init) => {
                assert.equal(String(url), 'https://api.notion.com/v1/users/me');
                assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer ' + input.token);
                return Response.json({
                    object: 'user',
                    type: 'bot',
                    id: '6c4a8e0f-c18d-4626-9d36-ce3663a4d28c',
                    bot: { owner: { type: 'workspace' }, workspace_id: workspace.workspaceId, workspace_name: workspace.workspaceName },
                });
            },
        },
    );
    assert.equal(encrypted.includes(input.token), false);
    assert.equal(await decrypt(encrypted), input.token);
    assert.deepEqual(result, credential);
});

test('failed Notion verification neither writes a replacement nor exposes the token in errors', async () => {
    let attempted = false;
    const db = store({
        saveCredential: async () => {
            attempted = true;
            return credential;
        },
    });
    for (const fetch of [
        async () => Response.json({ message: input.token }, { status: 401 }),
        async () => Response.json({ object: 'user', type: 'person', name: input.token }),
        async () => {
            throw new Error(input.token);
        },
    ]) {
        await assert.rejects(
            saveNotionToken(db, { ...input, replacement: { id: credential.id, version: 4 } }, { fetch }),
            err => err instanceof NotionApiError && !err.message.includes(input.token),
        );
    }
    assert.equal(attempted, false);
});

test('Notion revocation is scoped to the credential version that failed and ignores transient or page-access errors', async () => {
    const tokenEncrypted = await encrypt(input.token);
    let currentVersion = credential.version;
    let active = true;
    const invalidations: number[] = [];
    const db = store({
        getCredential: async (organizationId, id) => {
            assert.equal(organizationId, input.organizationId);
            assert.equal(id, credential.id);
            return { ...credential, organizationId, tokenEncrypted, status: active ? 'active' : 'invalid', version: currentVersion, updatedAt: new Date() };
        },
        invalidateCredential: async (organizationId, id, version) => {
            assert.equal(organizationId, input.organizationId);
            assert.equal(id, credential.id);
            invalidations.push(version);
            if (currentVersion === version) active = false;
        },
    });
    const read = (action: (token: string, version: number) => Promise<unknown>) => withNotionAccess(db, input.organizationId, credential.id, action);
    const revoked = new NotionApiError('Invalid token', false, undefined, true);
    await assert.rejects(
        read(async (token, version) => {
            assert.equal(token, input.token);
            assert.equal(version, credential.version);
            currentVersion++;
            throw revoked;
        }),
        /Invalid token/,
    );
    assert.equal(active, true);
    assert.deepEqual(invalidations, [4]);
    for (const error of [new NotionApiError('Throttled', true), new NotionApiError('Page inaccessible')]) {
        await assert.rejects(
            read(async () => {
                throw error;
            }),
            error,
        );
    }
    assert.deepEqual(invalidations, [4]);
    await assert.rejects(
        read(async () => {
            throw revoked;
        }),
        /Invalid token/,
    );
    assert.deepEqual(invalidations, [4, 5]);
    await assert.rejects(
        read(async () => assert.fail('Invalid credentials must never reach the client')),
        /Update the Notion integration token/,
    );
});
