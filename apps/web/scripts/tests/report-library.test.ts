import assert from 'node:assert/strict';
import test from 'node:test';
import { createLoader } from 'nuqs/server';
import { automationParsers, reportListParsers, serializeAutomation, serializeReportList } from '@/lib/work-documents/list-state';
import { sharedListParsers, serializeSharedList } from '@/lib/work-documents/shared-list-state';
import type { ScheduleView } from '@dory/shared/types/report-automation';
import { countUnread, getInboxEntries } from '@/lib/work-documents/report-inbox';

const scheduledAt = '2026-12-01T08:00:00Z';
const run: ScheduleView['runs'][number] = {
    id: 'first',
    state: 'accepted',
    scheduledAt,
    readAt: null,
    reason: null,
    batchId: null,
    actorId: 'member',
    changedBy: 'member',
};
const job: ScheduleView = {
    id: 'daily',
    channel: 'inbox',
    documentId: 'orders',
    name: 'Orders',
    state: 'active',
    reason: null,
    updatedAt: scheduledAt,
    cadence: { frequency: 'daily', zone: 'UTC', hour: 8, minute: 0, weekday: 1 },
    lastSuccess: null,
    nextAt: scheduledAt,
    busy: false,
    serviceId: null,
    actor: 'member',
    runs: [run],
};

test('inbox sorts individual deliveries by completion time across zones and marks scheduled fallbacks', () => {
    const jobs: ScheduleView[] = [
        { ...job, runs: [run, { ...run, id: 'second', finishedAt: '2026-12-01T17:00:00+08:00' }] },
        { ...job, id: 'late', state: 'paused', runs: [{ ...run, scheduledAt: '2026-12-01T07:00:00Z', finishedAt: '2026-12-01T10:00:00Z' }] },
    ];
    const entries = getInboxEntries(jobs);
    assert.deepEqual(
        entries.map(e => [e.jobId, e.runId, e.scheduled]),
        [
            ['late', 'first', false],
            ['daily', 'second', false],
            ['daily', 'first', true],
        ],
    );
    assert.equal(entries[2].time, scheduledAt);
    assert.equal(countUnread(entries), 3);
    assert.equal(jobs[0].runs[0].id, 'first');
});

test('same-time deliveries have stable job and run ordering and each counts once until read', () => {
    const earlier = { ...job, id: 'a', runs: [{ ...run, id: 'last', finishedAt: null }, run] };
    const entries = getInboxEntries([job, earlier]);
    assert.deepEqual(entries, getInboxEntries([{ ...earlier, runs: [...earlier.runs].reverse() }, job]));
    assert.deepEqual(
        entries.map(e => [e.jobId, e.runId]),
        [
            ['a', 'first'],
            ['a', 'last'],
            ['daily', 'first'],
        ],
    );
    for (const readAt of [scheduledAt, '2026-12-01T08:05:00Z']) {
        assert.equal(countUnread(getInboxEntries([{ ...job, runs: [{ ...run, readAt }] }, earlier])), 2);
    }
});

test('inbox excludes cancelled or inaccessible subscriptions, other channels and unsuccessful attempts', () => {
    const runs = (['running', 'sending', 'unknown', 'failed', 'cancelled', 'skipped'] as const).map(state => ({ ...run, id: state, state }));
    const entries = getInboxEntries([
        { ...job, reason: 'access' },
        { ...job, state: 'cancelled' },
        { ...job, channel: 'webhook' },
        { ...job, channel: 'email' },
        { ...job, channel: undefined, serviceId: 'refresh' },
        { ...job, runs },
    ]);
    assert.deepEqual(entries, []);
    assert.equal(countUnread(entries), 0);
});

test('the reports library keeps personal, shared and schedule filters isolated', () => {
    const input = { q: 'Olist & sales', archived: 'true', kind: 'work', tab: 'automation', view: 'inbox', unread: 'true' };
    const personal = createLoader(reportListParsers)(input);
    assert.equal(personal.archived, true);
    const href = serializeReportList('/team/reports/id/workspace?revision=2&componentId=sales', personal);
    const workspace = new URL(href, 'http://localhost');
    assert.equal(workspace.searchParams.get('q'), input.q);
    assert.equal(workspace.searchParams.get('revision'), '2');
    assert.equal(workspace.searchParams.get('componentId'), 'sales');
    assert.equal(workspace.searchParams.has('tab'), false);
    const shared = createLoader(sharedListParsers)(input);
    assert.equal(serializeSharedList('/team/reports/shared', shared), '/team/reports/shared?kind=work');
    const automation = createLoader(automationParsers)(input);
    assert.equal(serializeAutomation('/team/reports', automation), '/team/reports?tab=automation&view=inbox&unread=true');
    assert.deepEqual(createLoader(automationParsers)({ tab: 'bad', view: 'bad' }), { tab: null, view: 'schedules', unread: false, attention: false });
    assert.equal(createLoader(sharedListParsers)({ kind: 'unknown' }).kind, 'all');
});
