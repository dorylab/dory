import assert from 'node:assert/strict';
import test from 'node:test';
import { attestSource, verifiedSource } from '../src/snapshot-source.ts';

test('only signed display metadata for the same desktop login and session is accepted', t => {
    t.mock.timers.enable({ apis: ['Date'] });
    const viewer = { userId: 'a', organizationId: 'one', loginId: 'session' };
    const source = { id: 'app_one', driverId: 'lancedb', name: '演示' };
    const proof = attestSource('secret', viewer, 'sid', { ...source, path: 'private' });
    assert.deepEqual(verifiedSource('secret', viewer, 'sid', proof), source);
    assert.equal(verifiedSource('secret', viewer, 'sid2', proof), null);
    for (const key of Object.keys(viewer)) assert.equal(verifiedSource('secret', { ...viewer, [key]: 'other' }, 'sid', proof), null);
    assert.equal(verifiedSource('secret', viewer, 'sid', 'a' + proof), null);
    assert.equal(verifiedSource('other', viewer, 'sid', proof), null);
    t.mock.timers.tick(15001);
    assert.equal(verifiedSource('secret', viewer, 'sid', proof), null);
});
