import assert from 'node:assert/strict';
import test from 'node:test';
import { authorizeCall, grantedDriverFeatures } from '../dist/index.js';

const methods = ['browse', 'sqlRead_history', 'sqlWrite_copy'];
const source = { capabilities: ['sql.execute', 'sql.write'], methods };
const invoke = (features, method) => authorizeCall(features, { method: 'invoke', params: { method, args: { sqlWrite: true } } });

test('fixed SQL operations require session grants even if the caller knows a method name', () => {
    for (const [read, write, count] of [
        [false, false, 1],
        [false, true, 1],
        [true, false, 2],
        [true, true, 3],
    ]) {
        const features = grantedDriverFeatures(source, read, write);
        assert.deepEqual(features.methods, methods.slice(0, count));
        for (const name of methods.slice(0, count)) assert.equal(invoke(features, name).method, 'invoke');
        for (const name of methods.slice(count)) assert.throws(() => invoke({ ...features, methods }, name), /FORBIDDEN/);
        assert.throws(() => invoke(features, 'sqlWrite_missing'), /FORBIDDEN/);
        assert.throws(() => authorizeCall(features, { method: 'executeSql', params: { sql: 'SELECT 1', limit: 10 } }), /FORBIDDEN/);
    }
});
