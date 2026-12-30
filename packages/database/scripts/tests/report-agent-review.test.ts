import assert from 'node:assert/strict';
import test from 'node:test';
import type { WorkDocumentContent, WorkVisual } from '@dory/shared/types/work-document';

import { user, organizations, organizationMembers } from '../../src/postgres/schemas';
import { reportEditReasons } from '../../src/postgres/impl/work-documents/agent-review';
import { reportRetentionFixture } from './report-retention-fixture';

const line = { id: 'trend', title: 'Revenue', type: 'chart', evidenceId: 'sales', chart: { type: 'line', xKey: 'day', yKey: 'sales' } } satisfies WorkVisual;
const content: WorkDocumentContent = { markdown: 'Revenue', visuals: [line], knowledge: [], evidence: [] };

test('only presentation changes keep their existing data contract', () => {
    const current = { title: 'Report', content };
    const reasons = (change: Partial<WorkDocumentContent>) => reportEditReasons(current, { ...current, content: { ...content, ...change } });
    assert.deepEqual(reasons({ layouts: { version: 1, defaultLayout: 'dashboard' } }), []);
    assert.deepEqual(reasons({ visuals: [{ ...line, chart: { ...line.chart, type: 'bar', options: { colorPreset: 'rose' } } }] }), []);
    assert.deepEqual(reasons({ visuals: [{ ...line, chart: { ...line.chart, yKey: 'cost' } }] }), ['fields']);
    assert.deepEqual(reasons({ visuals: [{ ...line, chart: { ...line.chart, options: { valueFormat: { suffix: '%' } } } }] }), ['fields']);
    assert.deepEqual(
        reasons({
            visuals: [
                {
                    ...line,
                    simulation: {
                        inputs: [{ id: 'adjustment', label: 'Adjustment', control: 'number', minimum: -10, maximum: 10, defaultValue: 0, baseline: 0, step: 1 }],
                        outputs: [{ id: 'total', label: 'Total', formula: 'sum([sales]) + adjustment', display: 'number' }],
                    },
                },
            ],
        }),
        ['fields'],
    );
    assert.deepEqual(reasons({ layouts: { version: 1, defaultLayout: 'dashboard', dashboard: [{ id: 'v_0_trend', span: 3 }] } }), []);
    assert.deepEqual(
        reasons({ layouts: { version: 1, defaultLayout: 'dashboard', dashboard: [{ id: 'v_0_trend', binding: { filters: [{ filterId: 'region', column: 'city' }] } }] } }),
        ['fields'],
    );
    assert.deepEqual(reasons({ layouts: { version: 1, defaultLayout: 'slides', slides: [{ id: 'v_0_trend', scenario: { revenue: 'sales', cost: 'cost', costType: 'cost' } }] } }), [
        'fields',
    ]);
    assert.deepEqual(reasons({ visuals: [] }), ['removed']);
    assert.deepEqual(reasons({ markdown: 'A new conclusion' }), ['text']);
    assert.deepEqual(reasons({ visuals: [{ ...line, evidenceId: 'another' }] }), ['fields']);
});

test('review candidates are frozen, owner-scoped and committed at most once against their base revision', async () => {
    const { db, reports, seedEvidence, close } = await reportRetentionFixture();
    try {
        const owner = { organizationId: 'org', userId: 'alice' };
        await db.insert(user).values({ id: owner.userId, name: 'Owner', email: 'owner@example.test' });
        await db.insert(organizations).values({ id: owner.organizationId, name: 'Reports', ownerUserId: owner.userId });
        await db.insert(organizationMembers).values({ ...owner, role: 'owner', status: 'active' });
        const evidence = await seedEvidence('sales', [{ day: 1, sales: 42, cost: 7 }]);
        const seed = await reports.create({ ...owner, creationKey: 'test', title: 'Revenue', scope: { connectionIds: [] }, content: { ...content, markdown: '', visuals: [] } });
        const target = { ...owner, documentId: seed.id };
        const stage = async (requestId: string, expectedRevision: number, next: WorkDocumentContent) =>
            reports.stageAgent({
                ...target,
                requestId,
                expectedRevision,
                scope: seed.scope,
                title: seed.title,
                status: 'ready',
                content: next,
            });
        const initial = { ...content, evidence: [evidence] };
        await stage('create', seed.revision, initial);
        const first = await reports.finishAgent({ ...target, requestId: 'create' });
        assert.equal(first.version, 1);
        const presentation: WorkDocumentContent = { ...initial, visuals: [{ ...line, chart: { ...line.chart, type: 'bar' } }] };
        await stage('style', first.revision, presentation);
        const second = await reports.finishAgent({ ...target, requestId: 'style', targetVisualId: 'trend' });
        assert.equal(second.version, 2);
        // Interactive edits start with the private working copy, even for presentation-only edits.
        const workingContent = { ...presentation, markdown: 'Unsaved text' };
        const draft = await reports.initializeWorkingDraft({
            ...target,
            baseRevision: second.revision,
            state: { title: seed.title, content: workingContent, tabs: [], activeTabId: null, proseNeedsReview: false },
        });
        const workingTurn = async (requestId: string) => {
            const turn = { ...target, requestId };
            await reports.beginWorkingProposal({ ...turn, draft, content: workingContent });
            assert.equal((await reports.agentView(turn)).content.markdown, 'Unsaved text');
            assert.equal('workingProposal' in (await reports.agentView(turn)).content, false);
            await stage(requestId, second.revision, { ...workingContent, visuals: [line] });
            assert.ok('pendingReview' in (await reports.finishAgent({ ...turn, targetVisualId: line.id })));
            const [review] = await reports.pendingAgentEdits(turn);
            assert.equal(review.workingProposal, true);
            assert.equal(review.current.content.markdown, 'Unsaved text');
            assert.equal(review.stale, false);
            await assert.rejects(reports.finishAgent({ ...turn, approvalToken: review.token }), /working draft/);
            return { ...turn, token: review.token };
        };
        const workingLeft = await workingTurn('working-left');
        const workingRight = await workingTurn('working-right');
        const accept = (input: typeof workingLeft) => reports.acceptWorkingProposal({ ...input, merge: (state, content, title) => ({ ...state, content, title }) });
        await assert.rejects(accept({ ...workingLeft, token: workingRight.token }), /not|pending/);
        const accepted = await accept(workingLeft);
        assert.equal(accepted.draftRevision, draft.revision + 1);
        await assert.rejects(accept(workingLeft), /pending/);
        assert.equal((await reports.pendingAgentEdits(workingRight))[0].stale, true);
        await assert.rejects(accept(workingRight), /changed/);
        await reports.cancelAgentEdit(workingRight);
        const edited = await reports.workingDraft({ ...target, baseRevision: second.revision });
        assert.equal(edited?.state.content.visuals[0].chart?.type, 'line');
        assert.equal(edited?.state.content.markdown, 'Unsaved text');
        assert.equal('workingProposal' in edited!.state.content, false);
        assert.equal((await reports.get(target)).content.visuals[0].chart?.type, 'bar');
        assert.equal((await reports.versions(target)).length, 2);
        const change = { ...presentation, markdown: 'New headline' };
        await stage('outside', second.revision, change);
        await assert.rejects(reports.finishAgent({ ...target, requestId: 'outside', targetVisualId: 'trend' }), /selected component/);
        await reports.discardAgent({ ...target, requestId: 'outside' });
        const proposal = async (requestId: string) => {
            const turn = { ...target, requestId };
            const candidate = await stage(requestId, second.revision, change);
            assert.equal((await reports.pendingAgentEdits(turn)).length, 0);
            await assert.rejects(reports.finishAgent({ ...turn, approvalToken: 'bad' }), /no longer pending/);
            const result = await reports.finishAgent(turn);
            assert.ok('pendingReview' in result);
            const [pending] = await reports.pendingAgentEdits(turn);
            await reports.finishAgent(turn);
            assert.equal('pendingEdit' in (await reports.agentView(turn)).content, false);
            await reports.discardAgent(turn);
            assert.equal((await reports.pendingAgentEdits(turn))[0].token, pending.token);
            assert.equal((await reports.get(target)).revision, second.revision);
            assert.equal((await reports.versions(target)).length, 2);
            await assert.rejects(stage(requestId, candidate.revision, change), /awaiting review/);
            return { ...turn, token: pending.token, approvalToken: pending.token };
        };
        const canceled = await proposal('discard');
        await reports.cancelAgentEdit(canceled);
        await reports.cancelAgentEdit(canceled);
        await assert.rejects(reports.finishAgent(canceled), /No completed report/);
        const left = await proposal('left');
        const right = await proposal('right');
        await assert.rejects(reports.finishAgent({ ...left, userId: 'bob' }), /unavailable/);
        await assert.rejects(reports.finishAgent({ ...left, approvalToken: right.token }), /no longer pending/);
        const [saved, replay] = await Promise.all([reports.finishAgent(left), reports.finishAgent(left)]);
        assert.equal(saved.version, 3);
        assert.equal(replay.revision, saved.revision);
        assert.equal(saved.content.markdown, change.markdown);
        assert.equal('pendingEdit' in saved.content, false);
        await assert.rejects(reports.cancelAgentEdit(left), /already saved/);
        await assert.rejects(reports.finishAgent(right), /changed/);
        await reports.cancelAgentEdit(right);
        assert.deepEqual(await reports.pendingAgentEdits(target), []);
        assert.equal((await reports.versions(target)).length, 3);
        const groups = ['first', 'second'].map(id => ({ id, needsReview: true, references: [{ artifactId: evidence.artifactId }] }));
        const groupTurn = { ...target, requestId: 'evidence' };
        await stage(groupTurn.requestId, saved.revision, { ...change, evidenceGroups: groups });
        await reports.finishAgent(groupTurn);
        const [pending] = await reports.pendingAgentEdits(groupTurn);
        const approval = { ...groupTurn, approvalToken: pending.token };
        for (const reviewedEvidenceGroupIds of [[], ['first'], ['first', 'second', 'unknown'], ['first', 'first', 'second']])
            await assert.rejects(reports.finishAgent({ ...approval, reviewedEvidenceGroupIds }), /each changed evidence group/);
        assert.equal((await reports.get(target)).revision, saved.revision);
        const reviewed = await reports.finishAgent({ ...approval, reviewedEvidenceGroupIds: ['second', 'first'] });
        assert.deepEqual(
            reviewed.content.evidenceGroups?.map(group => group.needsReview),
            [false, false],
        );
    } finally {
        await close();
    }
});
