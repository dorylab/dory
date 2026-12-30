import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import type { ComponentProps } from 'react';
import { jsx } from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import { WorkReportNotice, WorkReportRollout } from '@/components/work-documents/work-report-rollout';
import type { WorkDocumentContent } from '@dory/shared/types/work-document';

import { WorkTurn } from '@/lib/server/work-turn';
import { disabledWorkReportStages, reportJobEnabled, reportJobMode, requireQueueEdit, requireReportContentWrite, requireWorkReportStage } from '@/lib/server/work-report-rollout';
import { marginPreset } from '@/lib/work-documents/report-simulation';
import { initialReportLayout } from '@/lib/server/unified-report';

const flag = 'DORY_WORK_REPORT_DISABLED_STAGES';
const kill = 'DORY_REPORT_AUTOMATION_DISABLED';
const original = [flag, kill, 'DORY_UNIFIED_REPORTS', 'DORY_UNIFIED_REPORT_CONVERSION', 'DORY_UNIFIED_REPORT_ORGANIZATIONS'].map(key => [key, process.env[key]] as const);
test.beforeEach(() => {
    for (const [name] of original) delete process.env[name];
});
test.afterEach(() => {
    for (const [name, value] of original) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
    }
});

test('default is enabled, rollback stages compose, unknown stage names fail closed', () => {
    assert.deepEqual(disabledWorkReportStages(), []);
    assert.equal(reportJobMode(), 'both');
    for (const stage of ['P1', 'P2', 'P3', 'P4'] as const) {
        process.env[flag] = stage;
        assert.deepEqual(disabledWorkReportStages(), [stage]);
        assert.throws(() => requireWorkReportStage(stage), /disabled/);
        assert.equal(reportJobEnabled('refresh'), stage !== 'P3');
        assert.equal(reportJobEnabled('delivery'), stage !== 'P4');
    }
    process.env[flag] = ' p1, P4  p2 p1';
    assert.deepEqual(disabledWorkReportStages(), ['P1', 'P2', 'P4']);
    assert.equal(reportJobMode(), 'refresh');
    process.env[kill] = '1';
    assert.equal(reportJobMode(), 'none');
    requireWorkReportStage('P3');
    process.env[flag] = 'P5';
    assert.deepEqual(disabledWorkReportStages(), ['P1', 'P2', 'P3', 'P4']);
});

test('unified reports can be piloted by organization, with independent legacy conversion and rollback', () => {
    const legacy: WorkDocumentContent = { markdown: 'Original', knowledge: [], evidence: [], visuals: [] };
    const unified = { ...legacy, layouts: initialReportLayout() };
    assert.equal(unified.layouts?.unified, true);
    process.env.DORY_UNIFIED_REPORT_ORGANIZATIONS = 'west, team-a';
    assert.equal(initialReportLayout('document', 'team-a')?.unified, true);
    assert.equal(initialReportLayout('document', 'team')?.defaultLayout, 'document');
    assert.equal(initialReportLayout(undefined, 'east'), undefined);
    assert.throws(() => requireReportContentWrite(legacy, unified, 'east'), /paused/);
    requireReportContentWrite(legacy, unified, 'team-a');
    process.env.DORY_UNIFIED_REPORT_CONVERSION = '0';
    assert.throws(() => requireReportContentWrite(legacy, unified, 'team-a'), /paused/);
    requireReportContentWrite(unified, unified, 'team-a');
    process.env.DORY_UNIFIED_REPORTS = '0';
    assert.throws(() => requireReportContentWrite(unified, unified, 'team-a'), /paused/);
    assert.throws(() => requireReportContentWrite(unified, legacy, 'team-a'), /paused/);
    requireReportContentWrite(legacy, legacy, 'team-a');
    assert.equal(initialReportLayout(undefined, 'team-a'), undefined);
});

test('P2 preserves queue reads and removal but refuses edits, insertion, reordering and automatic submissions', async () => {
    const queue = {
        drafts: [
            { id: 'a', text: 'First' },
            { id: 'b', text: 'Second' },
        ],
    };
    const edited = { drafts: [{ id: 'a', text: 'Another' }] };
    requireQueueEdit(queue, edited);
    process.env[flag] = 'P2';
    requireQueueEdit(queue, { drafts: queue.drafts.slice(1) });
    requireQueueEdit(queue, { drafts: [] });
    assert.throws(() => requireQueueEdit(queue, edited), /P2/);
    assert.throws(() => requireQueueEdit(queue, { drafts: [...queue.drafts].reverse() }), /P2/);
    assert.throws(() => requireQueueEdit(queue, { drafts: [{ id: 'c', text: 'New' }] }), /P2/);
    const turn = new WorkTurn();
    const db = {} as Parameters<WorkTurn['begin']>[0];
    const owner = { organizationId: 'org', userId: 'reader', sessionId: 's', requestId: 'r' };
    await assert.rejects(turn.begin(db, owner, { queued: true, messageId: 'new' }), /P2/);
    await assert.rejects(turn.begin(db, owner, { queued: false, regenerate: true, messageId: 'new' }), /P2/);
});

test('P3 freezes simulations, page mappings and slides but keeps unrelated saved report edits available', () => {
    const base: WorkDocumentContent = {
        markdown: 'Existing report',
        knowledge: [],
        evidence: [],
        visuals: [{ id: 'sales', title: 'Revenue', type: 'table', evidenceId: 'result' }],
        layouts: { version: 1, defaultLayout: 'dashboard', dashboard: [{ id: 'v_0_sales', binding: { grain: 'day' } }] },
    };
    const next = { ...base, markdown: 'Changed prose' };
    const interactive = { ...next, visuals: [{ ...base.visuals[0], simulation: marginPreset('sales', 'cost') }] };
    process.env[flag] = 'P3';
    requireReportContentWrite(base, next);
    requireReportContentWrite(interactive, { ...interactive, markdown: 'Adjusted' });
    assert.throws(() => requireReportContentWrite(base, interactive), /P3/);
    assert.throws(() => requireReportContentWrite(base, { ...next, layouts: { ...base.layouts!, dashboard: [{ id: 'v_0_sales', pageId: 'detail' }] } }), /P3/);
    assert.throws(() => requireReportContentWrite(base, { ...next, layouts: { ...base.layouts!, defaultLayout: 'slides' } }), /P3/);
    const unified: WorkDocumentContent = { ...base, layouts: { ...base.layouts!, unified: true } };
    const changeWidth: WorkDocumentContent = { ...unified, layouts: { ...unified.layouts!, dashboard: [{ ...unified.layouts!.dashboard![0], columns: 7 }] } };
    requireReportContentWrite(unified, changeWidth);
    assert.throws(
        () =>
            requireReportContentWrite(unified, { ...changeWidth, layouts: { ...changeWidth.layouts!, dashboard: [{ ...changeWidth.layouts!.dashboard![0], breakBefore: true }] } }),
        /P3/,
    );
    process.env[flag] = 'P1';
    assert.throws(() => requireReportContentWrite(base, next), /P1/);
});

test('authenticated Work and Report routes announce only the affected stages in each supported language', () => {
    for (const locale of ['en', 'es', 'ja', 'zh']) {
        const { WorkReportRollout: messages } = JSON.parse(readFileSync(new URL('../../../../packages/i18n/src/locales/' + locale + '.json', import.meta.url), 'utf8')) as {
            WorkReportRollout: Record<string, string>;
        };
        const render = (path: string) =>
            renderToStaticMarkup(
                jsx(NextIntlClientProvider, {
                    locale,
                    timeZone: 'UTC',
                    messages: { WorkReportRollout: messages },
                    children: jsx(WorkReportRollout, {
                        disabled: disabledWorkReportStages(),
                        children: jsx(WorkReportNotice, { path } satisfies ComponentProps<typeof WorkReportNotice>),
                    } satisfies ComponentProps<typeof WorkReportRollout>),
                } satisfies ComponentProps<typeof NextIntlClientProvider>),
            );
        process.env[flag] = '';
        assert.equal(render('/org/reports'), '');
        process.env[flag] = 'P2';
        assert.ok(render('/org/work').includes(messages.P2));
        assert.equal(render('/org/reports/private'), '');
        process.env[flag] = 'P1,P3,P4';
        for (const stage of ['P1', 'P3', 'P4']) assert.ok(render('/org/reports/private').includes(messages[stage]));
        assert.equal(render('/org/connections'), '');
    }
});
