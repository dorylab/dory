import assert from 'node:assert/strict';
import test from 'node:test';
import { appRouteScope } from '../../main/apps/route-scope.js';

test('settings overlay does not disconnect an installed app or change its source scope', () => {
    const route = (path: string, last?: string) => appRouteScope('http://localhost' + path, last);
    const initial = route('/org/app_a/apps/versions');
    assert.equal(route('/org/settings/appearance', initial), initial);
    assert.equal(route('/org/settings/editor', initial), initial);
    assert.equal(route('/org/app_a/sql-console?table=images', initial), initial);
    assert.notEqual(route('/org/settings/appearance'), initial);
    assert.notEqual(route('/other/settings/appearance', initial), initial);
    assert.notEqual(route('/org/app_b/apps/versions', initial), initial);
    assert.notEqual(route('/org/connections', initial), initial);
    assert.notEqual(route('/login', initial), initial);
});
