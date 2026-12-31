import assert from 'node:assert/strict';
import test from 'node:test';
import { initialChatCheckpoints } from '@dory/shared/types/chat-checkpoints';
import type { ChatMessageToolRow } from '@/components/agent-runs/chat-tool-activity';
import { visibleTraceActivity } from '@/components/agent-runs/trace-activity';
import { highlightSql } from '@/components/agent-runs/trace-sql-highlight';
import { buildChatTimeline, type ChatTimelineItem } from '@/lib/agent-runs/chat-timeline';

function tool(toolCallId: string, toolName: string, output?: unknown): ChatMessageToolRow {
    return { toolCallId, toolName, output, state: 'output-available', content: null };
}

test('visible write receipts replace only the matching SDK and recorded activity', () => {
    const rows = [
        tool('one', 'workWrite', { status: 'pending', id: 'batch' }),
        tool('two', 'dory_write', { actionId: 'query.change', data: { id: 'batch' } }),
        tool('other', 'dory_write', { id: 'unrelated' }),
        tool('read', 'sqlRunner', { id: 'batch' }),
        tool('unknown', 'workWrite', { status: 'unavailable' }),
    ];
    const items: ChatTimelineItem[] = rows.map(({ toolCallId }) => ({ id: toolCallId, kind: 'tool', toolCallId }));
    items.push({ id: 'visible', kind: 'content', relatedToolCallId: 'read', persistent: true, content: 'result' });
    const events = [
        { eventId: 'saved', toolName: 'workWrite', inputSummary: { batchId: 'batch' } },
        { eventId: 'tool', toolName: 'dory_write', inputSummary: { toolCallId: 'two' } },
        { eventId: 'query', toolName: 'sqlRunner', inputSummary: { toolCallId: 'read', batchId: 'batch' } },
        { eventId: 'failure', toolName: 'workWrite', status: 'error' },
    ];
    const result = visibleTraceActivity(items, rows, events, ['batch']);
    assert.deepEqual(
        result.rows.map(row => row.toolCallId),
        ['other', 'read', 'unknown'],
    );
    assert.deepEqual(
        result.items.map(item => item.id),
        ['other', 'read', 'unknown', 'visible'],
    );
    assert.deepEqual(
        result.events.map(event => event.eventId),
        ['query', 'failure'],
    );
    assert.deepEqual(visibleTraceActivity(items, rows, events, []), { items, rows, events });
});

test('a checkpoint receipt removes a duplicated local approval even before the server event arrives', () => {
    const checkpoints = initialChatCheckpoints();
    checkpoints.actions = [{ id: 'action', toolName: 'dory_plugin_write', toolCallId: 'sdk', receiptId: 'receipt', state: 'failed', writeOutcome: 'pending' }];
    checkpoints.entries = [{ id: 'local', kind: 'tool', eventId: 'action', toolName: 'dory_plugin_write', sequence: 1, revision: 1 }];
    const items: ChatTimelineItem[] = [{ id: 'local', kind: 'tool', toolCallId: 'local' }];
    const result = visibleTraceActivity(items, [tool('local', 'dory_plugin_write')], [], ['receipt'], checkpoints);
    assert.deepEqual(result, { items: [], rows: [], events: [] });
    assert.equal(buildChatTimeline(result.items, result.rows, result.events).count, 0);
});

test('a matching recorded action removes only its own call, including duplicate SDK output', () => {
    const rows = [tool('a', 'dory_write'), tool('b', 'workImport', { status: 'duplicate', id: 'receipt' }), tool('c', 'dory_write')];
    const events = [
        { eventId: 'first', toolName: 'dory_write', status: 'running', inputSummary: { toolCallId: 'a' } },
        { eventId: 'evt', toolName: 'dory_write', inputSummary: { toolCallId: 'a' }, outputSummary: { id: 'receipt', status: 'pending' } },
    ];
    const result = visibleTraceActivity([], rows, events, ['receipt']);
    assert.deepEqual(
        result.rows.map(row => row.toolCallId),
        ['c'],
    );
    assert.equal(result.events.length, 0);
});

test('SQL syntax highlights preserve distinct long statements with identical ends, blank lines and trailing whitespace', async () => {
    const statements = ["'a'", "'b'"].map(literal => `\r\n-- ${'🦊'.repeat(110)}\r\nSELECT ${literal} AS note\n\nFROM "main"."table"; -- ${'x'.repeat(110)}\t\r\n`);
    const results = await Promise.all(statements.map(highlightSql));
    for (const [index, spans] of results.entries()) {
        assert.equal(spans.map(span => span.content).join(''), statements[index]);
        assert.ok(spans.some(span => span.style?.color && span.style?.['--shiki-dark']));
    }
});
