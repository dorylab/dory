import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { serializeSignedCookie } from 'better-call';
import { canRunLocalUserAction } from '../../lib/actions/server/local-user-access';

process.env.DORY_RUNTIME = 'desktop';
process.env.BETTER_AUTH_SECRET = 'device-secret-only-for-local-access-tests';
const require = createRequire(import.meta.url);
const filename = require.resolve('server-only');
require.cache[filename] = { id: filename, filename, loaded: true, exports: {} } as NodeJS.Module;
const { isLocalUser, requiresAccountForSavedQueries } = await import('../../lib/auth/local-user');
const { isLocalUserRequest } = await import('../../lib/server/desktop-cloud');

test('desktop local users can save SQL without changing their anonymous identity', () => {
    const local = { id: 'local', isAnonymous: true };
    assert.equal(isLocalUser(local), true);
    assert.equal(isLocalUser({ id: 'account', isAnonymous: false }), false);
    assert.equal(isLocalUser(null), false);
    assert.equal(requiresAccountForSavedQueries(local), false);
    assert.equal(requiresAccountForSavedQueries({ id: 'account' }), false);
});

test('only a device session suppresses cloud metadata requests, not recovery alone or an unrelated session', async () => {
    const cookie = await serializeSignedCookie('better-auth.session_token', 'local-session', process.env.BETTER_AUTH_SECRET!);
    const recovery = 'dory.local_recovery=recoverable';
    assert.equal(isLocalUserRequest(new Headers({ cookie })), true);
    assert.equal(isLocalUserRequest(new Headers({ cookie: recovery })), false);
    assert.equal(isLocalUserRequest(new Headers({ cookie: recovery + '; better-auth.session_token=other' })), false);
});

test('local model features can use workspace authorization without opening unknown or billing operations', () => {
    for (const id of ['ai.fix-sql-error', 'ai.schemaTags', 'ai.savedQueryMetadata', 'ai.tabTitle', 'ai.tableStatsInsights', 'chart.runAnalysis']) {
        assert.equal(canRunLocalUserAction(id, 'me', {}), true, id);
    }
    assert.equal(canRunLocalUserAction('ai.unknown', 'me', {}), false);
    assert.equal(canRunLocalUserAction('billing.update', 'me', {}), false);
});

test('local history only covers this user’s SQL console for a specific connection', () => {
    const input = { userId: 'me', connectionId: 'connection', sources: ['console', 'user_sql_console'] };
    const allowed = (value: unknown) => canRunLocalUserAction('query.auditSearch', 'me', value);
    assert.equal(allowed(input), true);
    for (const bad of [{ userId: 'other' }, { connectionId: '' }, { sources: [] }, { sources: ['console', 'ai_sql_runner'] }, { sources: undefined }]) {
        assert.equal(allowed({ ...input, ...bad }), false);
    }
    assert.equal(allowed({}), false);
    assert.equal(allowed(null), false);
});
