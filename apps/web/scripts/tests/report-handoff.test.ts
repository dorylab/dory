import assert from 'node:assert/strict';
import test from 'node:test';
import type { ReportResultPointer, ReportUpdateItem } from '@dory/shared/types/report-updates';
import { reportHandoffChoices, reportHandoffOptions } from '@/lib/work-documents/sql-handoff';

const original: ReportResultPointer = {
    tabId: 'source',
    sessionId: 'run',
    resultSetId: 'authors',
    connectionId: 'github',
    database: 'main',
    sql: 'SELECT SUM(authors) FROM daily',
    setIndex: 0,
    rowCount: 3,
};
const other = { ...original, resultSetId: 'repos', setIndex: 1, sql: 'SELECT repo FROM repos' };
const bindings = { authors: original, repos: other };
const result = { ...original, sessionId: 'revision', tabId: 'draft', resultSetId: 'distinct', sql: 'SELECT COUNT(DISTINCT author_id) FROM prs' };
const revision: ReportUpdateItem = {
    id: 'edit',
    sourceTabId: original.tabId,
    tabId: result.tabId,
    title: 'PR authors',
    originalSql: [original.sql, other.sql].join('; '),
    sql: [other.sql, result.sql].join('; '),
    executedSql: result.sql,
    results: [result],
};

test('partial and reordered executions require explicit selection for ambiguous report sources', () => {
    const reorder = {
        ...revision,
        executedSql: revision.sql,
        results: [
            { ...other, tabId: result.tabId, setIndex: 0 },
            { ...result, setIndex: 1 },
        ],
    };
    for (const edit of [revision, reorder]) {
        assert.deepEqual(reportHandoffOptions(edit, bindings), []);
        const options = reportHandoffChoices(edit, bindings);
        assert.equal(options.length, 1);
        assert.equal(options[0].result.resultSetId, 'distinct');
        assert.equal(options[0].sourceArtifactId, undefined);
        assert.equal(reportHandoffChoices(edit, bindings, { distinct: 'authors' })[0].sourceArtifactId, 'authors');
        assert.equal(reportHandoffChoices(edit, bindings, { previous: 'authors' })[0].sourceArtifactId, undefined);
        assert.equal(reportHandoffChoices(edit, bindings, { distinct: 'not-a-candidate' })[0].sourceArtifactId, undefined);
    }
});

test('only a unique valid source in the original tab, connection and database is selected automatically', () => {
    const options = reportHandoffOptions(revision, {
        authors: original,
        otherTab: { ...other, tabId: 'other' },
        otherConnection: { ...other, connectionId: 'private' },
        otherDatabase: { ...other, database: 'private' },
    });
    assert.deepEqual(options, [{ sourceArtifactId: 'authors', result, executedSql: result.sql }]);
    assert.deepEqual(reportHandoffOptions({ ...revision, originalSql: null }, bindings), []);
    assert.deepEqual(reportHandoffOptions({ ...revision, needsReview: true }, bindings), []);
    assert.deepEqual(reportHandoffOptions({ ...revision, results: [{ ...result, sql: original.sql + ';' }] }, { authors: original }), []);
});
