import assert from 'node:assert/strict';
import test from 'node:test';
import type { WorkDocumentView } from '@dory/shared/types/work-document';

import { getResumeReportId } from '@/lib/ai/chat-response-state';
import { requestedReportLayout, resolveReportWorkflow } from '@/lib/chat-context/output-intent';
import { chatContextSchema } from '@/lib/chat-context/types';
import { reportTargetReference, reportTargetUrl } from '@/lib/chat-context/report-target';
import { reportVisualContext } from '@/lib/server/report-visual-context';

const report: WorkDocumentView = {
    id: 'coffee',
    title: 'Coffee',
    revision: 17,
    version: 3,
    chatId: 'original',
    createdAt: '',
    updatedAt: '',
    status: 'ready',
    archivedAt: null,
    scope: { connectionIds: ['coffee'], projectId: 'shops' },
    content: {
        markdown: '',
        knowledge: [],
        visuals: [
            { id: 'margin-card', type: 'metric', title: '毛利率', evidenceId: 'result', metric: { column: 'margin', rowIndex: 0, format: 'percent', percentScale: 'whole' } },
        ],
        evidence: [
            {
                artifactId: 'result',
                title: 'Query',
                connectionId: 'coffee',
                connectionName: 'Coffee',
                runId: null,
                capturedAt: '',
                sql: 'select 65.63 as margin',
                columns: ['margin'],
                rows: [{ margin: 65.63 }],
                rowCount: 1,
                truncated: false,
                snapshotId: 'snapshot',
            },
        ],
    },
};

test('only direct dashboard requests create a new report layout', () => {
    const context = chatContextSchema.parse({});
    for (const text of [
        '基于咖啡店数据做个经营看板',
        '请帮我生成销售Dashboard',
        '搭建一张仪表盘',
        '请从零创建并保存一份「门店 · 经营分析 Dashboard」，使用当前数据。',
        'Create a “Monthly dashboard”',
        'Build a sales dashboard.',
        'Create a Dashboard for sales',
        '生成一个Dashboard，按城市划分',
    ]) {
        assert.equal(requestedReportLayout(text), 'dashboard', text);
        assert.equal(resolveReportWorkflow(context, text, null, []).outputIntent, 'report', text);
    }
    for (const text of [
        '不要做经营看板',
        '能否搭建仪表盘？',
        '创建看板失败了',
        'How do I create a dashboard?',
        'Don’t make a dashboard',
        'What does “Create a dashboard” mean?',
        '> Make a dashboard',
        '`创建看板`',
        '生成看板？',
        '不要新建「季度经营看板」',
        '解释创建「经营 Dashboard」',
        '请问如何创建「季度经营看板」？',
        '更新这个 Dashboard',
    ]) {
        assert.equal(requestedReportLayout(text), undefined, text);
        assert.equal(resolveReportWorkflow(context, text, null, []).outputIntent, 'answer', text);
    }
    assert.equal(requestedReportLayout('生成月度报告'), 'document');
    assert.equal(resolveReportWorkflow(context, '生成销售看板', 'open', []).documentId, 'open');
    assert.equal(resolveReportWorkflow(context, 'Build a new sales dashboard', 'open', []).documentId, null);
});

test('continuing an interrupted creation binds the original draft even after another attempt failed before saving', () => {
    const message = (id: string, userMessageId: string, documentId: string, resumeUserMessageId?: string) => ({
        id,
        role: 'assistant',
        metadata: { userMessageId, resumeUserMessageId, completion: { report: { documentId, saved: false } } },
    });
    const history = [message('first', 'prompt', 'draft'), message('unrelated', 'other', 'private'), message('second', 'retry', '', 'prompt'), message('later', 'prompt', 'newer')];
    const id = getResumeReportId(history, 'second', 'prompt');
    assert.equal(id, 'draft');
    assert.equal(getResumeReportId(history, 'unknown', 'prompt'), null);
    assert.equal(getResumeReportId(history, 'second', 'different'), null);
    const context = chatContextSchema.parse({ outputIntent: 'report', references: [] });
    const question = '新建一份经营报告并保存';
    assert.deepEqual(resolveReportWorkflow(context, question, id, [], true), {
        outputIntent: 'answer',
        documentId: 'draft',
        ambiguous: false,
        readOnly: false,
        requireUpdate: true,
    });
    assert.equal(resolveReportWorkflow(context, question, id, []).documentId, null);
});

test('report target links bind the revision and preserve the project without copying the old session into a new Work', () => {
    const path = (fresh: boolean) => new URL(reportTargetUrl('my org', report, 'margin-card', 'ask', fresh, 'dashboard'), 'http://localhost');
    assert.equal(path(true).searchParams.get('targetLayout'), 'dashboard');
    assert.equal(reportTargetReference(report, 'margin-card', 'ask', 'slides')?.layout, 'slides');
    assert.equal(path(false).pathname, '/my%20org/work');
    assert.equal(path(false).searchParams.get('chat'), 'original');
    assert.equal(path(true).searchParams.get('chat'), null);
    assert.equal(path(true).searchParams.get('newWork'), 'true');
    assert.equal(path(true).searchParams.get('project'), 'shops');
    assert.equal(path(true).searchParams.get('targetRevision'), '17');
    assert.equal(path(true).searchParams.get('visualId'), 'margin-card');
});

test('ask stays read-only, edit targets the original visual, and stale or missing selections cannot be edited', () => {
    const ask = reportTargetReference(report, 'margin-card', 'ask')!;
    const edit = reportTargetReference(report, 'margin-card', 'edit')!;
    const askFlow = resolveReportWorkflow(chatContextSchema.parse({ references: [ask] }), '改成百分比，保存报告', 'another', []);
    assert.equal(askFlow.readOnly, true);
    assert.equal(askFlow.documentId, report.id);
    const editFlow = resolveReportWorkflow(chatContextSchema.parse({ references: [edit] }), '按百分比显示', 'another', []);
    assert.equal(editFlow.requireUpdate, true);
    assert.equal(editFlow.documentId, report.id);
    const context = reportVisualContext(report, { ...ask, visualTitle: 'wrong' }, 'user', false);
    assert.equal(context?.id, 'margin-card');
    assert.equal(context?.title, '毛利率');
    assert.equal(context?.sql, undefined);
    assert.equal(context?.snapshotId, 'snapshot');
    assert.equal(context?.metric?.column, 'margin');
    assert.deepEqual(context?.metricValues, [{ column: 'margin', rowIndex: 0, value: 65.63 }]);
    assert.throws(() => reportVisualContext(report, { ...edit, revision: 16 }, 'user', true), /changed/);
    assert.throws(() => reportVisualContext(report, { ...edit, visualId: 'missing' }, 'user', true), /no longer/);
    assert.throws(() => reportVisualContext(report, { ...edit, visualId: undefined }, 'user', true), /Choose/);
});

test('whole-report prompts retain a version and allow an explicit edit in both original and fresh Work', () => {
    for (const id of ['', null]) {
        const reference = reportTargetReference(report, id, 'ask');
        assert.deepEqual(reference, { kind: 'report', id: report.id, title: report.title, revision: 17, version: 3 });
        const context = chatContextSchema.parse({ references: [reference] });
        assert.equal(resolveReportWorkflow(context, 'What is gross margin?', null, []).readOnly, true);
        const edit = resolveReportWorkflow(context, '修改报告标题', null, []);
        assert.equal(edit.requireUpdate, true);
        assert.equal(edit.documentId, report.id);
        assert.equal(resolveReportWorkflow(context, '生成一份新的报告', report.id, []).outputIntent, 'report');
        assert.equal(reportTargetReference(report, id, 'edit'), null);
    }
});
