import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import type { WorkDocumentContent } from '@dory/shared/types/work-document';
import type { Nodes } from 'mdast';
import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import { unified } from 'unified';

import { reportOutline } from '@/lib/work-documents/report-core';
import { reportLayoutItems } from '@/lib/work-documents/report-layout';

function renderedText(node: Nodes): string {
    if (node.type === 'text' || node.type === 'code' || node.type === 'inlineCode') return node.value;
    if (!('children' in node)) return '';
    const separator = ['root', 'list', 'listItem', 'table', 'tableRow', 'blockquote'].includes(node.type) ? ' ' : '';
    return node.children.map(renderedText).join(separator);
}
const normalize = (value: string) => value.replace(/\s+/g, ' ').trim();

/** A browser selection is a locator, never a source of report content. */
export function selectedAnswerText(markdown: string, selection?: string) {
    if (!selection) return markdown;
    const text = normalize(renderedText(unified().use(remarkParse).use(remarkGfm).parse(markdown)));
    const needle = normalize(selection);
    const index = text.indexOf(needle);
    if (!needle || index < 0) throw new DatabaseError('The selected text is no longer in this answer.', 409);
    return text.slice(index, index + needle.length);
}

export function insertAnswer(content: WorkDocumentContent, section: string, anchorId?: string) {
    const body = content.body ?? '';
    if (!anchorId) return [body.trimEnd(), section].filter(Boolean).join('\n\n');
    const items = reportLayoutItems(content, 'dashboard').items;
    const anchor = items.find(item => item.placement.id === anchorId);
    if (!anchor) throw new DatabaseError('The insertion position changed. Select it again.', 409);
    const outline = reportOutline(body, content.visuals).slice(1);
    const visualId = anchor.block.visualId;
    const ordinal = visualId ? Number(anchor.placement.id.split('_')[1]) : 0;
    const block = visualId ? outline.filter(item => item.visualId === visualId)[ordinal] : outline.find(item => body.slice(item.start, item.end) === anchor.block.source);
    if (!block && !visualId) throw new DatabaseError('The insertion position changed. Select it again.', 409);
    const offset = block?.end ?? body.length;
    return [body.slice(0, offset).trimEnd(), section, body.slice(offset).trimStart()].filter(Boolean).join('\n\n');
}

/** Manual order can differ from MDX order. Keep a new block on the selected page, beside the selected occurrence. */
export function placeAnswer(prior: WorkDocumentContent, next: WorkDocumentContent, anchorId?: string) {
    if (!next.layouts || !anchorId) return;
    const old = new Set(reportLayoutItems(prior, 'dashboard').items.map(item => item.placement.id));
    const all = reportLayoutItems(next, 'dashboard').items.map(item => item.placement);
    const kept = all.filter(item => old.has(item.id));
    const index = kept.findIndex(item => item.id === anchorId);
    if (index < 0) throw new DatabaseError('The insertion position changed. Select it again.', 409);
    const additions = all.filter(item => !old.has(item.id)).map(placement => ({ ...placement, pageId: kept[index].pageId }));
    kept.splice(index + 1, 0, ...additions);
    next.layouts = { ...next.layouts, dashboard: kept };
}
