import assert from 'node:assert/strict';
import test from 'node:test';
import type { SqlHandoffEvidence } from '@dory/shared/types/sql-handoff';
import { extractKnowledgeProposals, changesForProposal, shareableSql, safeBusinessText } from '../../lib/server/knowledge-proposal';
import { assertHandoffScope } from '../../lib/server/knowledge-writeback-access';

const pointer = { connectionId: 'github', rowCount: 3, database: 'main', sessionId: 's1', resultSetId: 'r1', setIndex: 0, tabId: 'tab' };
const old = "SELECT repo,day,count(distinct author_id) FROM pr_opened WHERE day >= '2026-11-02' GROUP BY repo, day";
const corrected = "SELECT repo,count(distinct author_id) FROM pr_opened WHERE day >= '2026-11-25' GROUP BY repo";
function evidence(sql = corrected): SqlHandoffEvidence {
    return {
        source: 'work',
        workId: 'w',
        sourceMessageId: 'answer',
        items: [
            {
                original: { ...pointer, sql: old },
                result: { ...pointer, sessionId: 's2', resultSetId: 'r2', sql },
                title: 'PR authors',
                sourceArtifactId: 'src',
                artifactId: 'edit',
                executedAt: '2026-12-01T00:00:00Z',
                columns: ['repo', 'authors'],
            },
        ],
    };
}
const draft = {
    kind: 'metric',
    itemIndex: 0,
    title: 'PR authors',
    definition: 'Count authors once per repository over the observation period.',
    basis: 'The day is no longer a grouping key.',
    conditions: 'Per repository',
    exceptions: '',
    inferred: false,
    fields: ['repo', 'author_id'],
};
const input = { evidence: evidence(), locale: 'en', question: 'How many authors?', explanation: '', candidates: [] };

test('incidental changes do not invoke the model', async () => {
    for (const sql of [old, old.replace('2026-11-02', '2026-11-25'), old.replace('repo, day', 'repo,day') + '; -- comment', old + ' ORDER BY repo DESC LIMIT 20']) {
        assert.deepEqual(await extractKnowledgeProposals({ ...input, evidence: evidence(sql), generate: async () => assert.fail('unexpected model request') }), []);
    }
});
test('changed grain is a private inferred rule and verified comparison, not a date default', async () => {
    const quote = 'Count each day separately.';
    const candidates = [{ title: 'PR authors', sourceId: 's', knowledgeModelId: 'k', revision: 1, itemIndex: 0, excerpt: quote }];
    const proposals = await extractKnowledgeProposals({
        ...input,
        candidates,
        generate: async (_, prompt) => {
            assert.ok(!prompt.includes('2026-') && !prompt.includes('r2'));
            return JSON.stringify({
                kind: 'suggest',
                suggestions: [
                    {
                        ...draft,
                        comparisons: [
                            { candidate: 0, quote, relation: 'conflict' },
                            { candidate: 1, quote, relation: 'duplicate' },
                        ],
                    },
                ],
            });
        },
    });
    assert.equal(proposals[0].inferred, true);
    assert.deepEqual(proposals[0].comparisons, [{ sourceId: 's', knowledgeModelId: 'k', revision: 1, quote, relation: 'conflict' }]);
});
test('reject unverifiable references, model-selected targets and embedded SQL', async () => {
    for (const bad of [{ fields: ['missing'] }, { itemIndex: 1 }, { knowledgeModelId: 'another' }, { definition: corrected }, { definition: 'email user@private.test' }]) {
        await assert.rejects(extractKnowledgeProposals({ ...input, generate: async () => JSON.stringify({ kind: 'suggest', suggestions: [{ ...draft, ...bad }] }) }));
    }
    assert.equal(shareableSql(corrected), true);
    assert.equal(shareableSql(corrected + ' -- token'), false);
    assert.equal(shareableSql("select * from users where email='private@example.com'"), false);
    assert.equal(safeBusinessText(old), false);
    assert.deepEqual(changesForProposal(evidence('SELECT password FROM users')), []);
});
test('a handoff must fit both connection and database scopes and cannot enable disabled knowledge', () => {
    const scope = { connectionIds: ['github'], databasesByConnection: { github: ['main'] } };
    assert.doesNotThrow(() => assertHandoffScope(scope, evidence()));
    assert.throws(() => assertHandoffScope({ ...scope, knowledgeMode: 'none' }, evidence()));
    assert.throws(() => assertHandoffScope({ ...scope, connectionIds: ['other'] }, evidence()));
    assert.throws(() => assertHandoffScope({ ...scope, databasesByConnection: { github: ['forbidden'] } }, evidence()));
});

test('the default handoff prompt is not treated as a user-supplied definition', async () => {
    for (const explanation of [
        '按这版 SQL 继续分析。',
        '按这版继续',
        'Continue with this revised SQL.',
        'この変更後の SQL で分析を続けてください。',
        'Continúa con el SQL modificado.',
    ]) {
        const [proposal] = await extractKnowledgeProposals({
            ...input,
            explanation,
            generate: async (_, prompt) => {
                assert.equal(JSON.parse(prompt).explanation, '');
                return JSON.stringify({ kind: 'suggest', suggestions: [draft] });
            },
        });
        assert.equal(proposal.inferred, true);
    }
});
