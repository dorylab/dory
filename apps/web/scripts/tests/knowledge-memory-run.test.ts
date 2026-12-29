import assert from 'node:assert/strict';
import test from 'node:test';
import { eligibleMemoryRun, matchesMemoryRun } from '../../app/(app)/[organization]/[connectionId]/sql-console/memory-run';
import type { QueryExecutePayload } from '../../lib/client/sql-console-query-stream';

const run = { userId: 'user', organizationId: 'org', connectionId: 'conn', sessionId: 'session', tabId: 'tab' };
const result = { setIndex: 0, sessionId: run.sessionId, status: 'success', sqlOp: 'SELECT' };
const payload: QueryExecutePayload = {
    session: { ...run, sqlText: 'SELECT * FROM orders WHERE is_test = false', status: 'success', source: 'sql-console' },
    queryResultSets: [result],
    results: [],
};

test('SQL hints require a finished, matching, successful single read in the console', () => {
    assert.ok(eligibleMemoryRun(run, payload, true));
    assert.equal(eligibleMemoryRun(run, payload, false), false);
    for (const session of [
        { source: 'data-preview' },
        { source: 'query-history' },
        { userId: 'other' },
        { connectionId: 'other' },
        { sessionId: 'other' },
        { tabId: 'other' },
        { status: 'canceled' },
        { status: 'error' },
        { status: 'running' },
    ] as const) {
        assert.equal(eligibleMemoryRun(run, { ...payload, session: { ...payload.session, ...session } }, true), false);
    }
    for (const queryResultSets of [
        [],
        [result, result],
        [{ ...result, status: 'error' }],
        [{ ...result, setIndex: 1 }],
        [{ ...result, sqlOp: 'DDL' }],
        [{ ...result, sqlOp: 'INSERT' }],
        [{ ...result, sessionId: 'other' }],
    ]) {
        assert.equal(eligibleMemoryRun(run, { ...payload, queryResultSets }, true), false);
    }
});

test('SQL hint cannot migrate to another session, tab, set, organization, user or connection', () => {
    const current = { ...run, setIndex: 0 };
    assert.ok(matchesMemoryRun(run, current));
    for (const key of Object.keys(run)) {
        assert.equal(matchesMemoryRun(run, { ...current, [key]: 'other' }), false);
    }
    assert.equal(matchesMemoryRun(run, { ...current, setIndex: 1 }), false);
    assert.equal(matchesMemoryRun(run, { ...current, sessionId: undefined }), false);
});
