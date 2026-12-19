import 'server-only';

import { createHash } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { z } from 'zod';

import { KNOWLEDGE_SOURCE_MAX_BYTES, type KnowledgeConnectorSnapshot } from '@dory/database/postgres/impl/knowledge';

export type NotionClientOptions = { fetch?: typeof fetch };

export class NotionApiError extends Error {
    constructor(
        message: string,
        public readonly retryable = false,
        public readonly retryAt?: Date,
        public readonly unauthorized = false,
    ) {
        super(message);
    }
}

const missingPage = 'A selected Notion page is unavailable. Check page access or update the selection.';
const incomplete = 'Notion returned incomplete data. No knowledge content was changed.';
const limit = 'Notion synchronization exceeds the size limit. Select fewer or smaller pages.';
const uuid = z.uuid().toLowerCase();
const signedParameter = /[?&](?:x-amz-|x-goog-|awsaccesskeyid=|signature=)/i;
const text = z.string().transform(value => value.replaceAll('\0', ''));
function stripSignedUrls(value: string) {
    return value.replace(/https?:\/\/[^\s<>"']+/gi, url => (signedParameter.test(url) ? '' : url));
}
const richText = z.array(z.object({ plain_text: text })).transform(parts => stripSignedUrls(parts.map(part => part.plain_text).join('')));
const workspace = z.object({
    object: z.literal('user'),
    type: z.literal('bot'),
    id: uuid,
    bot: z.object({ owner: z.object({ type: z.enum(['workspace', 'user']) }), workspace_id: uuid, workspace_name: text.nullish() }),
});
const page = z.object({
    object: z.literal('page'),
    id: uuid,
    parent: z.object({ type: z.string() }),
    in_trash: z.boolean(),
    properties: z.record(z.string(), z.object({ type: z.string(), title: richText.optional() })),
});
const block = z.looseObject({
    object: z.literal('block'),
    id: uuid,
    type: z.string(),
    has_children: z.boolean(),
    in_trash: z.boolean(),
});
const list = z.object({
    object: z.literal('list'),
    truncated: z.literal(false).optional(),
    has_more: z.boolean(),
    next_cursor: z.string().min(1).nullable(),
});
const pages = list.extend({ results: z.array(page) });
const blocks = list.extend({ results: z.array(block) });
const pageMarkdown = z.object({
    object: z.literal('page_markdown'),
    id: uuid,
    markdown: text,
    truncated: z.boolean(),
    unknown_block_ids: z.array(uuid),
});

function checked<T>(schema: z.ZodType<T>, data: unknown) {
    const result = schema.safeParse(data);
    if (!result.success) throw new NotionApiError(incomplete);
    return result.data;
}

async function request<T>(token: string, path: string, schema: z.ZodType<T>, options: NotionClientOptions, body?: object) {
    for (let attempt = 0; ; attempt++) {
        let response: Response;
        try {
            response = await (options.fetch ?? fetch)('https://api.notion.com/v1/' + path, {
                method: body ? 'POST' : 'GET',
                headers: { Authorization: 'Bearer ' + token, 'Notion-Version': '2026-12-01', 'Content-Type': 'application/json' },
                body: body ? JSON.stringify(body) : undefined,
                cache: 'no-store',
                redirect: 'error',
                signal: AbortSignal.timeout(30_000),
            });
        } catch {
            throw new NotionApiError('Notion request timed out or could not connect.', true);
        }
        const data: unknown = await response.json().catch(() => null);
        if (response.ok) return checked(schema, data);
        if (response.status === 401) throw new NotionApiError('Notion integration token is invalid. Update the token.', false, undefined, true);
        if (response.status === 403 || response.status === 404) throw new NotionApiError(missingPage);
        const limited = response.status === 429 || response.status === 529;
        if (limited || response.status >= 500) {
            const details = z.object({ additional_data: z.object({ rate_limit_reason: z.string().optional(), retry_after: z.string().optional() }) }).safeParse(data);
            const info = details.data?.additional_data;
            if (info?.rate_limit_reason === 'public_api_request_blocked') throw new NotionApiError('Notion has restricted API access for this integration.');
            const seconds = Number(response.headers.get('retry-after') ?? info?.retry_after);
            const retryAt = Number.isFinite(seconds) && seconds >= 0 ? new Date(Date.now() + seconds * 1000) : undefined;
            // Resume a long traversal at the throttled request. Let the job queue handle longer waits and repeated failures.
            if (limited && (path.startsWith('blocks/') || path.startsWith('pages/')) && attempt === 0 && retryAt && seconds <= 60) {
                await sleep(seconds * 1000);
                continue;
            }
            throw new NotionApiError(limited ? 'Notion rate limit reached.' : 'Notion is temporarily unavailable.', true, retryAt);
        }
        throw new NotionApiError('Notion API request failed (' + response.status + ').');
    }
}

export async function readNotionWorkspace(token: string, options: NotionClientOptions = {}) {
    const user = await request(token, 'users/me', workspace, options);
    // Personal access tokens also return a bot, but expose the creator's pages to everyone sharing the credential.
    if (user.bot.owner.type !== 'workspace') throw new NotionApiError('Use a Notion internal integration token owned by the workspace.');
    return { id: user.bot.workspace_id, name: user.bot.workspace_name?.trim() || 'Notion', botId: user.id };
}

function pageInfo(result: z.infer<typeof list>, after?: string) {
    if (result.has_more !== Boolean(result.next_cursor) || result.next_cursor === after) throw new NotionApiError('Notion returned an invalid pagination cursor.');
    return { hasNextPage: result.has_more, endCursor: result.next_cursor };
}

function selectable(item: z.infer<typeof page>) {
    return !item.in_trash && ['workspace', 'page_id', 'block_id'].includes(item.parent.type);
}

function describePage(item: z.infer<typeof page>) {
    const title = Object.values(item.properties).find(prop => prop.type === 'title')?.title;
    if (title === undefined) throw new NotionApiError(incomplete);
    // A stable page URL also avoids copying expiring download URLs or query parameters.
    return { id: item.id, name: title.trim() || 'Untitled', url: 'https://www.notion.so/' + item.id.replaceAll('-', '') };
}

export async function listNotionPages(token: string, input: { after?: string; search?: string }, options: NotionClientOptions = {}) {
    const result = await request(token, 'search', pages, options, {
        filter: { property: 'object', value: 'page' },
        page_size: 100,
        query: input.search?.trim() || undefined,
        start_cursor: input.after,
    });
    const nodes = result.results.filter(selectable).map(describePage);
    return { nodes, pageInfo: pageInfo(result, input.after) };
}

async function getPage(token: string, id: string, options: NotionClientOptions) {
    const item = await request(token, 'pages/' + id, page, options);
    if (item.id !== id || !selectable(item)) throw new NotionApiError(missingPage);
    return describePage(item);
}

function pageSelection(pageIds: string[]) {
    return new Set(checked(z.array(uuid).min(1).max(100), pageIds));
}

export async function validateNotionPageIds(token: string, pageIds: string[], options: NotionClientOptions = {}) {
    for (const id of pageSelection(pageIds)) await getPage(token, id, options);
}

async function* children(token: string, parent: string, options: NotionClientOptions) {
    const cursors = new Set<string>();
    let cursor: string | undefined;
    do {
        const params = new URLSearchParams({ page_size: '100' });
        if (cursor) params.set('start_cursor', cursor);
        const result = await request(token, 'blocks/' + parent + '/children?' + params, blocks, options);
        cursor = pageInfo(result, cursor).endCursor ?? undefined;
        if (cursor && cursors.has(cursor)) throw new NotionApiError('Notion returned an invalid pagination cursor.');
        if (cursor) cursors.add(cursor);
        for (const item of result.results) if (!item.in_trash) yield item;
    } while (cursor);
}

type Block = z.infer<typeof block>;
const textBody = z.object({ rich_text: richText, checked: z.boolean().optional(), language: z.string().optional() });
const omitted = new Set(['child_database', 'link_to_page', 'link_preview', 'bookmark', 'embed', 'image', 'audio', 'video', 'pdf', 'file', 'unsupported']);
const unsafeMarkup = /!\[|<(?:image|pdf|file|audio|video|mail|bookmark|embed|database|synced-block-reference|unknown|link-preview|external_object_instance)\b/i;

function markdown(item: Block) {
    const body = item[item.type];
    if (item.type === 'divider') return '---';
    if (item.type === 'equation') return '$$' + checked(z.object({ expression: text }), body).expression + '$$';
    if (item.type === 'table_row') {
        const { cells } = checked(z.object({ cells: z.array(richText) }), body);
        return '| ' + cells.map(cell => cell.replaceAll('|', '\\|').replaceAll('\n', ' ')).join(' | ') + ' |';
    }
    if (
        ![
            'heading_1',
            'heading_2',
            'heading_3',
            'heading_4',
            'paragraph',
            'bulleted_list_item',
            'numbered_list_item',
            'to_do',
            'callout',
            'quote',
            'toggle',
            'code',
            'template',
        ].includes(item.type)
    )
        return '';
    // Import only visible text. Never serialize file descriptors, annotations, mention targets or signed hrefs.
    const { rich_text: value, checked: done, language } = checked(textBody, body);
    if (item.type.startsWith('heading_')) return '#'.repeat(Number(item.type.at(-1))) + ' ' + value;
    if (item.type === 'code') {
        const fence = '~'.repeat((value.match(/~+/g) ?? []).reduce((n, run) => Math.max(n, run.length + 1), 3));
        return fence + (language?.match(/^[a-z0-9+#-]+$/i)?.[0] ?? '') + '\n' + value + '\n' + fence;
    }
    if (item.type === 'bulleted_list_item') return '- ' + value;
    if (item.type === 'numbered_list_item') return '1. ' + value;
    if (item.type === 'to_do') return (done ? '- [x] ' : '- [ ] ') + value;
    if (item.type === 'quote' || item.type === 'callout') return '> ' + value.replaceAll('\n', '\n> ');
    return value;
}

export async function readNotionConnectorSnapshot(token: string, pageIds: string[], options: NotionClientOptions = {}): Promise<KnowledgeConnectorSnapshot> {
    const pending = pageSelection(pageIds);
    const parents = new Map<string, string>();
    const names = new Map<string, string>();
    const folders: NonNullable<KnowledgeConnectorSnapshot['folders']> = [];
    const files: KnowledgeConnectorSnapshot['files'] = [];
    let total = 0;

    // The block API paginates even large pages. Follow actual child pages, never arbitrary links or linked databases.
    for (const id of pending) {
        const { name, url } = await getPage(token, id, options);
        names.set(id, name);
        const heading = '# ' + name + '\n\n';
        const lines: string[] = [];
        let bytes = Buffer.byteLength(heading);
        function append(line: string) {
            bytes += Buffer.byteLength(line) + 1;
            if (bytes > KNOWLEDGE_SOURCE_MAX_BYTES || total + bytes > 50_000_000) throw new NotionApiError(limit);
            lines.push(line);
        }
        const visited = new Set<string>([id]);
        let useBlocks = false;
        async function visit(parent: string, depth: number) {
            if (depth > 256) throw new NotionApiError(incomplete);
            let tableHeader = true;
            for await (const item of children(token, parent, options)) {
                if (visited.has(item.id)) throw new NotionApiError(incomplete);
                visited.add(item.id);
                if (omitted.has(item.type) || (item.type === 'synced_block' && checked(z.object({ synced_from: z.unknown() }), item.synced_block).synced_from !== null)) {
                    useBlocks = true;
                    continue;
                }
                if (item.type === 'child_page') {
                    if (parents.has(item.id) && parents.get(item.id) !== id) throw new NotionApiError(incomplete);
                    parents.set(item.id, id);
                    pending.add(item.id);
                    if (pending.size > 5000) throw new NotionApiError(limit);
                    continue;
                }
                const line = markdown(item);
                if (line) append(line);
                if (item.type === 'table_row' && tableHeader) {
                    const columns = checked(z.object({ cells: z.array(z.unknown()) }), item.table_row).cells.length;
                    append('|' + ' --- |'.repeat(columns));
                    tableHeader = false;
                }
                if (item.has_children) await visit(item.id, depth + 1);
            }
        }
        await visit(id, 0);
        // Prefer Notion's rich Markdown. File blocks produce temporary signed URLs in that export.
        // Fall back to the fully paginated block text only when every omitted subtree is accounted for.
        let body = lines.join('\n');
        if (!useBlocks) {
            const result = await request(token, 'pages/' + id + '/markdown?markdown_version=v2', pageMarkdown, options);
            if (result.id !== id || (result.truncated && !result.unknown_block_ids.length) || result.unknown_block_ids.some(blockId => blockId === id || !visited.has(blockId))) {
                throw new NotionApiError(incomplete);
            }
            if (!result.truncated && !result.unknown_block_ids.length && !unsafeMarkup.test(result.markdown) && !signedParameter.test(result.markdown)) body = result.markdown;
        }
        const contentText = heading + body;
        const size = Buffer.byteLength(contentText);
        total += size;
        if (size > KNOWLEDGE_SOURCE_MAX_BYTES || total > 50_000_000) throw new NotionApiError(limit);
        files.push({ path: 'page/' + id + '.md', title: name, sourceUrl: url, format: 'markdown', contentText, sha: createHash('sha256').update(contentText).digest('hex') });
    }

    // Resolve the hierarchy after traversal so selecting a child before its parent produces the same tree.
    const containers = new Set(parents.values());
    let index = 0;
    for (const [id, name] of names) {
        if (containers.has(id)) folders.push({ id, name, parent: parents.get(id) ?? '' });
        const trail: { id: string; name: string }[] = [];
        for (let ancestor = containers.has(id) ? id : parents.get(id); ancestor; ancestor = parents.get(ancestor)) {
            if (trail.length >= 256) throw new NotionApiError(incomplete);
            trail.unshift({ id: ancestor, name: names.get(ancestor)! });
        }
        files[index++].folderTrail = trail;
    }
    return { files, folders };
}
