import assert from 'node:assert/strict';
import test from 'node:test';
import { buildDefaultOrganizationValues } from '../../lib/auth/anonymous-lifecycle/common';
import { buildCreateOrganizationRequest } from '../../lib/auth/organization-provisioning';

test('buildCreateOrganizationRequest omits headers for server-owned provisioning', () => {
    const request = buildCreateOrganizationRequest({
        auth: {},
        userId: 'user_1',
        name: 'User workspace',
        slug: 'user-workspace',
        provisioningKind: 'system_default',
    });

    assert.equal('headers' in request, false);
    assert.deepEqual(request.body, {
        name: 'User workspace',
        slug: 'user-workspace',
        userId: 'user_1',
        keepCurrentActiveOrganization: false,
    });
});

test('buildCreateOrganizationRequest preserves headers for session-backed organization creation', () => {
    const headers = new Headers({ cookie: 'better-auth.session_token=session_1' });
    const request = buildCreateOrganizationRequest({
        auth: {},
        headers,
        userId: 'user_1',
        name: 'Manual workspace',
        slug: 'manual-workspace',
        provisioningKind: 'manual',
    });

    assert.equal(request.headers, headers);
    assert.deepEqual(request.body, {
        name: 'Manual workspace',
        slug: 'manual-workspace',
        userId: 'user_1',
        keepCurrentActiveOrganization: false,
    });
});

test('new personal teams use the display name with an email-local-part fallback', () => {
    const userId = '12345678-1234';
    assert.deepEqual(buildDefaultOrganizationValues(userId, 'sam@example.test', '  Sam Lee  '), {
        name: 'Sam Lee’s Team',
        slug: 'sam-lee-s-team-12345678',
    });
    for (const displayName of ['', undefined, 'sam@example.test']) {
        assert.equal(buildDefaultOrganizationValues(userId, 'sam@example.test', displayName).name, 'sam’s Team');
    }
    assert.equal(buildDefaultOrganizationValues(userId, null).name, 'My Team');
});
