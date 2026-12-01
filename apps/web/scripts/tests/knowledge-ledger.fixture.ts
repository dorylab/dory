import assert from 'node:assert/strict';
import type { APIRequestContext } from '@playwright/test';
import Database from 'better-sqlite3';

export async function seedKnowledgeLedger(http: APIRequestContext, file: string) {
    for (const endpoint of ['/api/auth/sign-in/anonymous', '/api/auth/anonymous/bootstrap']) {
        const response = await http.post(endpoint, { data: {} });
        assert.ok(response.ok(), endpoint + ' ' + response.status());
    }
    async function action(actionId: string, input: unknown) {
        const resp = await http.post('/api/actions/execute', { data: { actionId, input } });
        const result = await resp.json();
        assert.ok(result.ok, actionId + ': ' + JSON.stringify(result.error ?? result.message ?? resp.status()));
        return result.data;
    }
    const sqlite = new Database(file);
    try {
        sqlite.exec("create table ledger(kind text, dollars integer); insert into ledger values ('sale',250),('credit',43),('pending',19)");
    } finally {
        sqlite.close();
    }
    const { connection } = await action('connection.create', { payload: { connection: { name: 'Finance', type: 'sqlite', engine: 'sqlite', database: 'main', path: file } } });
    const { id: knowledgeModelId } = await action('knowledge.create', { name: 'Finance', connectionIds: [connection.id] });
    const shared = { knowledgeModelId, connectionId: connection.id };
    const document = await action('knowledge.createKnowledgeSource', {
        ...shared,
        fileName: 'Revenue policy.md',
        contentText:
            'Recognized revenue is measured using the linked ledger query. All dollars are positive magnitudes. Add transactions with kind sale, deduct kind credit, and exclude kind pending.',
    });
    const query = await action('knowledge.createVerifiedQuery', {
        knowledgeModelId,
        sourceConnectionId: connection.id,
        title: 'Recognized revenue ledger',
        question: 'Which events enter recognized revenue?',
        description: 'Canonical ledger inputs. Use the linked Revenue policy to aggregate.',
        sql: 'SELECT kind, dollars FROM ledger',
        knowledgeSourceIds: [document.id],
    });
    return { connection, knowledgeModelId, shared, document, query, action };
}

export type Citation = { ref: string; revision: string; deepLink: string };
export type Trace = { answer: string; calls: Array<{ name: string; input: Record<string, unknown>; output: Record<string, unknown> }> };

export function chatTrace(stream: string): Trace {
    const calls = new Map<string, Trace['calls'][number]>();
    let answer = '';
    for (const line of stream.split('\n')) {
        if (!line.startsWith('data: ') || line.startsWith('data: [DONE]')) continue;
        const event = JSON.parse(line.slice(6));
        if (event.type === 'error') throw new Error(event.errorText);
        if (event.type === 'text-start') answer = '';
        if (event.type === 'text-delta') answer += event.delta;
        if (event.type === 'tool-input-available') calls.set(event.toolCallId, { name: event.toolName, input: event.input, output: {} });
        const call = calls.get(event.toolCallId);
        if (call && event.type === 'tool-output-available') call.output = event.output;
    }
    return { answer, calls: [...calls.values()] };
}

export function verify(trace: Trace, amount: number, requiredRefs: string[]) {
    const sqlIndex = trace.calls.findIndex(
        call =>
            ['sqlRunner', 'dory_run_readonly_sql'].includes(call.name) &&
            Object.values(((call.output.previewRows ?? call.output.result) as Record<string, unknown>[] | undefined)?.[0] ?? {}).some(value => Number(value) === amount),
    );
    assert.ok(sqlIndex >= 0, 'Expected an executed SQL result of ' + amount + '; tools: ' + trace.calls.map(call => call.name).join(', '));
    const reads = trace.calls
        .slice(0, sqlIndex)
        .filter(call => ['dory_read_asset', 'read_asset'].includes(call.name))
        .map(call => call.output.citation as Citation);
    for (const ref of requiredRefs) {
        const citation = reads.find(read => read?.ref === ref);
        assert.ok(citation, 'Missing prior read of ' + ref);
        assert.ok(
            trace.answer.includes(new URL(citation.deepLink, 'http://localhost').pathname + new URL(citation.deepLink, 'http://localhost').search),
            'Missing citation link for ' + ref,
        );
        assert.ok(trace.answer.includes(citation.revision.slice(0, 8)), 'Missing citation version for ' + ref);
    }
    assert.ok(trace.answer.includes(String(amount)));
    return { sql: String(trace.calls[sqlIndex]!.input.sql), revision: reads.find(read => read.ref === requiredRefs[0])!.revision };
}
