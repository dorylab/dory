import assert from 'node:assert/strict';
import test from 'node:test';

import { desktopAuthReturnPath, desktopSignInRedirect, parseDesktopAuthCallback } from '../../lib/auth/desktop-sign-in';
import type { DesktopAuthSnapshot } from '../../lib/auth/desktop-auth-snapshot';

function snapshot(): DesktopAuthSnapshot {
    return {
        version: 1,
        user: {
            id: 'user_1',
            email: 'user@example.com',
            name: 'User',
            image: null,
            emailVerified: true,
        },
        activeOrganizationId: 'org_1',
        organization: {
            id: 'org_1',
            slug: 'team',
            name: 'Team',
        },
        access: null,
        accessUpdatedAt: null,
        accessExpiresAt: null,
        updatedAt: '2026-06-05T00:00:00.000Z',
        expiresAt: '2026-06-12T00:00:00.000Z',
    };
}

test('desktop sign-in stays available without an account and from an anonymous desktop snapshot', () => {
    assert.equal(desktopSignInRedirect(null, '/connections'), null);
    const local = snapshot();
    local.user.isAnonymous = true;
    assert.equal(desktopSignInRedirect(local, '/team/connections'), null);
});

test('desktop sign-in redirects full accounts to safe app destinations', () => {
    assert.equal(desktopSignInRedirect(snapshot(), null), '/');
    assert.equal(desktopSignInRedirect(snapshot(), '/team/connections'), '/team/connections');
    for (const callback of ['/sign-in?callbackURL=/', '/welcome', '/sign-up', 'https://external.example', '//external.example', '/\\external.example', '/a/..//external.example']) {
        assert.equal(desktopSignInRedirect(snapshot(), callback), '/');
    }
});

test('account switches discard previous workspace links and keep explicit account destinations', () => {
    const nextWorkspace = { id: 'org_new', slug: 'new-workspace' };
    assert.equal(desktopAuthReturnPath('/old-workspace/work?chat=old', nextWorkspace), '/');
    assert.equal(desktopAuthReturnPath('/old-workspace/reports', null), '/');
    for (const callback of ['/org_new/reports', '/new-workspace/work?chat=123', '/mcp/authorize?requestId=abc%2Bdef', '/organization/accept-invitation?invitationId=123']) {
        assert.equal(desktopAuthReturnPath(callback, nextWorkspace), callback);
    }
});

test('desktop callbacks distinguish account tickets, password resets and errors', () => {
    assert.deepEqual(parseDesktopAuthCallback('dory://auth-complete?ticket=abc'), { type: 'ticket', ticket: 'abc' });
    assert.deepEqual(parseDesktopAuthCallback('dory-beta://reset-password?token=a%2Bb'), { type: 'reset', token: 'a+b' });
    assert.deepEqual(parseDesktopAuthCallback('dory://auth-complete?error=declined&ticket=abc'), { type: 'error', message: 'declined' });
    for (const link of ['invalid', 'dory://auth-complete', 'dory://reset-password?ticket=abc', 'dory://other?ticket=abc']) {
        assert.deepEqual(parseDesktopAuthCallback(link), { type: 'error' });
    }
});
