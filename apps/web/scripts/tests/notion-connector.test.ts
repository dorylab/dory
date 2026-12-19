import assert from 'node:assert/strict';
import test from 'node:test';

import { listNotionPages, NotionApiError, readNotionConnectorSnapshot, readNotionWorkspace, validateNotionPageIds } from '../../lib/server/notion-client';

const id = (n: number) => '5fb81887-57e2-4856-94bc-' + String(n).padStart(12, '0');
const rich = (plain_text: string) => [{ plain_text, href: 'https://example.com/?X-Amz-Signature=secret' }];
const page = (n: number, type = 'workspace') => ({
    object: 'page',
    id: id(n),
    parent: { type },
    in_trash: false,
    properties: { title: { type: 'title', title: rich('Page ' + n) } },
});
const block = (n: number, type: string, value: object, has_children = false) => ({
    object: 'block',
    id: id(n),
    type,
    [type]: value,
    has_children,
    in_trash: false,
});
const list = (results: object[], next_cursor: string | null = null) => ({ object: 'list', results, next_cursor, has_more: next_cursor !== null });
const markdown = (n: number, content: string, unknown_block_ids: string[] = []) => ({
    object: 'page_markdown',
    id: id(n),
    markdown: content,
    truncated: unknown_block_ids.length > 0,
    unknown_block_ids,
});
const path = (n: number) => 'pages/' + id(n);
const children = (n: number) => 'blocks/' + id(n) + '/children?page_size=100';
const exportPath = (n: number) => path(n) + '/markdown?markdown_version=v2';
function mock(responses: Record<string, object>) {
    const calls: { url: string; init?: RequestInit }[] = [];
    const fetcher: typeof fetch = async (url, init) => {
        const name = String(url).replace('https://api.notion.com/v1/', '');
        calls.push({ url: name, init });
        const value = responses[name];
        if (!value) return new Response(null, { status: 404 });
        return value instanceof Response ? value.clone() : Response.json(value);
    };
    return { calls, fetch: fetcher };
}

test('Notion verifies the token bot and returns only safe workspace fields', async () => {
    const user = { object: 'user', type: 'bot', id: id(1), bot: { owner: { type: 'workspace' }, workspace_name: 'Docs', workspace_id: id(2) }, name: 'Bot', avatar_url: 'secret' };
    const client = mock({ 'users/me': user });
    assert.deepEqual(await readNotionWorkspace('token', client), { id: id(2), name: 'Docs', botId: id(1) });
    const { init } = client.calls[0];
    const headers = new Headers(init?.headers);
    assert.equal(headers.get('authorization'), 'Bearer token');
    assert.equal(headers.get('notion-version'), '2026-12-01');
    assert.equal(init?.cache, 'no-store');
    assert.equal(init?.redirect, 'error');
    await assert.rejects(readNotionWorkspace('token', mock({ 'users/me': { ...user, type: 'person' } })), /incomplete/);
    await assert.rejects(readNotionWorkspace('token', mock({ 'users/me': { ...user, bot: {} } })), /incomplete/);
    await assert.rejects(readNotionWorkspace('token', mock({ 'users/me': { ...user, bot: { ...user.bot, owner: { type: 'user' } } } })), /internal integration/);
});

test('Notion searches by title with pagination and excludes trash and database rows, including on direct selection', async () => {
    const trashed = { ...page(3), in_trash: true };
    const row = page(4, 'data_source_id');
    const client = mock({ search: list([page(1), page(2, 'page_id'), trashed, row], 'next'), [path(1)]: page(1), [path(3)]: trashed, [path(4)]: row });
    const result = await listNotionPages('token', { after: 'start', search: 'Page' }, client);
    assert.equal(client.calls[0].init?.method, 'POST');
    assert.deepEqual(JSON.parse(String(client.calls[0].init?.body)), { filter: { property: 'object', value: 'page' }, page_size: 100, query: 'Page', start_cursor: 'start' });
    assert.deepEqual(result.pageInfo, { hasNextPage: true, endCursor: 'next' });
    assert.deepEqual(
        result.nodes.map(item => item.name),
        ['Page 1', 'Page 2'],
    );
    await validateNotionPageIds('token', [id(1), id(1)], client);
    assert.equal(client.calls.length, 2);
    for (const index of [3, 4, 5]) await assert.rejects(validateNotionPageIds('token', [id(index)], client), /unavailable/);
    await assert.rejects(validateNotionPageIds('token', ['../../outside'], client), /incomplete/);
    await assert.rejects(readNotionConnectorSnapshot('token', [], client), /incomplete/);
    await assert.rejects(listNotionPages('token', { after: 'next' }, client), /pagination/);
});

test('Notion paginates nested blocks, retains the hierarchy for overlapping selections and preserves rich Markdown', async () => {
    const client = mock({
        [path(1)]: page(1),
        [path(2)]: page(2, 'block_id'),
        [path(3)]: page(3, 'page_id'),
        [children(1)]: list([block(10, 'toggle', { rich_text: rich('Toggle') }, true)]),
        [children(10)]: list([block(11, 'paragraph', { rich_text: rich('Start') })], 'a+b'),
        [children(10) + '&start_cursor=a%2Bb']: list([block(2, 'child_page', { title: 'Page 2' })]),
        [children(2)]: list([block(3, 'child_page', { title: 'Page 3' })]),
        [children(3)]: list([]),
        [exportPath(1)]: markdown(1, '**Bold** and _emphasis_'),
        [exportPath(2)]: markdown(2, 'Middle'),
        [exportPath(3)]: markdown(3, ''),
    });
    const snapshot = await readNotionConnectorSnapshot('token', [id(2), id(1), id(2)], client);
    assert.equal(snapshot.files.length, 3);
    const root = snapshot.files.find(item => item.title === 'Page 1')!;
    assert.equal(root.sourceUrl, 'https://www.notion.so/' + id(1).replaceAll('-', ''));
    assert.equal(root.path, 'page/' + id(1) + '.md');
    assert.equal(root.contentText, '# Page 1\n\n**Bold** and _emphasis_');
    assert.deepEqual(snapshot.files.find(item => item.title === 'Page 3')!.folderTrail, [
        { id: id(1), name: 'Page 1' },
        { id: id(2), name: 'Page 2' },
    ]);
    assert.deepEqual(
        snapshot.folders?.find(folder => folder.id === id(2)),
        { id: id(2), parent: id(1), name: 'Page 2' },
    );
    assert.equal(client.calls.filter(call => call.url === path(2)).length, 1);
    const again = await readNotionConnectorSnapshot('token', [id(1)], client);
    assert.equal(again.files[0].sha, root.sha);
    assert.deepEqual(again.files[2].folderTrail, snapshot.files[2].folderTrail);
});

test('Notion uses structured text on pages with media and does not copy temporary URLs or follow references', async () => {
    const client = mock({
        [path(1)]: page(1),
        [children(1)]: list([
            block(2, 'heading_2', { rich_text: rich('Report') }),
            block(3, 'image', { file: { url: 'https://example.org/signed' } }),
            block(12, 'paragraph', { rich_text: rich('https://example.org/temp?X-Amz-Signature=secret') }),
            block(4, 'child_database', { title: 'Excluded' }, true),
            block(5, 'link_to_page', { page_id: id(20) }, true),
            block(6, 'synced_block', { synced_from: { block_id: id(30) } }, true),
            block(7, 'to_do', { rich_text: rich('Verified'), checked: true }),
            block(8, 'table', {}, true),
            { ...block(9, 'child_page', { title: 'Trash' }), in_trash: true },
        ]),
        [children(8)]: list([block(10, 'table_row', { cells: [rich('Region'), rich('Count')] }), block(11, 'table_row', { cells: [rich('US'), rich('12')] })]),
    });
    const snapshot = await readNotionConnectorSnapshot('token', [id(1)], client);
    assert.equal(snapshot.files[0].contentText, '# Page 1\n\n## Report\n- [x] Verified\n| Region | Count |\n| --- | --- |\n| US | 12 |');
    assert.equal(client.calls.length, 3);
    assert.doesNotMatch(JSON.stringify(snapshot), /secret|signed|Excluded|Trash/);
});

test('truncated Notion exports recover from fully read blocks only, and unexpected signed Markdown never reaches a snapshot', async () => {
    const source = { [path(1)]: page(1), [children(1)]: list([block(2, 'paragraph', { rich_text: rich('Complete') })]) };
    for (const exported of [markdown(1, 'Partial', [id(2)]), markdown(1, '![title](https://files.example.com/?X-Amz-Signature=secret)')]) {
        const snapshot = await readNotionConnectorSnapshot('token', [id(1)], mock({ ...source, [exportPath(1)]: exported }));
        assert.equal(snapshot.files[0].contentText, '# Page 1\n\nComplete');
    }
    const read = (exported: object) => readNotionConnectorSnapshot('token', [id(1)], mock({ ...source, [exportPath(1)]: exported }));
    await assert.rejects(read(markdown(1, 'Partial', [id(77)])), /incomplete/);
    await assert.rejects(read({ ...markdown(1, 'Partial'), truncated: true }), /incomplete/);
    await assert.rejects(read(markdown(1, '界'.repeat(3_400_000))), /size limit/);
});

test('Notion rejects partial, missing, cyclic or malformed pages instead of committing incomplete snapshots', async () => {
    const read = (results: object, more: Record<string, object> = {}) =>
        readNotionConnectorSnapshot('token', [id(1)], mock({ [path(1)]: page(1), [children(1)]: results, ...more }));
    await assert.rejects(read(list([], 'again'), { [children(1) + '&start_cursor=again']: list([], 'again') }), /pagination/);
    await assert.rejects(read(list([], 'missing')), /unavailable/);
    await assert.rejects(read({ ...list([]), has_more: true }), /pagination/);
    await assert.rejects(read(list([block(1, 'child_page', {})])), /incomplete/);
    await assert.rejects(read(list([block(2, 'paragraph', {})])), /incomplete/);
    await assert.rejects(read(list([block(2, 'child_page', {})]), { [exportPath(1)]: markdown(1, '') }), /unavailable/);
});

test('Notion resumes a throttled block request without restarting a snapshot', async () => {
    const client = mock({ [path(1)]: page(1), [children(1)]: list([]), [exportPath(1)]: markdown(1, 'Recovered') });
    let attempts = 0;
    const snapshot = await readNotionConnectorSnapshot('token', [id(1)], {
        fetch: async (url, init) => {
            if (String(url).endsWith(children(1)) && attempts++ === 0) return new Response(null, { status: 429, headers: { 'Retry-After': '0' } });
            return client.fetch(url, init);
        },
    });
    assert.equal(attempts, 2);
    assert.equal(client.calls.filter(call => call.url === path(1)).length, 1);
    assert.match(snapshot.files[0].contentText, /Recovered/);
});

test('Notion distinguishes invalid credentials from scoped access failures, throttling and outages without exposing API details', async () => {
    const error = (status: number, extra = {}) => mock({ 'users/me': Response.json({ message: 'secret', ...extra }, { status, headers: { 'Retry-After': '90' } }) });
    for (const status of [401, 403, 404, 429, 503, 529]) {
        await assert.rejects(readNotionWorkspace('token', error(status)), failure => {
            assert.ok(failure instanceof NotionApiError);
            assert.equal(failure.unauthorized, status === 401);
            assert.equal(failure.retryable, status >= 429);
            if (failure.retryable) assert.ok(failure.retryAt!.getTime() >= Date.now() + 89_000);
            assert.doesNotMatch(failure.message, /secret/);
            return true;
        });
    }
    await assert.rejects(readNotionWorkspace('token', error(429, { additional_data: { rate_limit_reason: 'public_api_request_blocked' } })), { retryable: false });
    await assert.rejects(
        readNotionWorkspace('token', {
            fetch: async () => {
                throw new Error('secret');
            },
        }),
        { retryable: true, message: 'Notion request timed out or could not connect.' },
    );
});
