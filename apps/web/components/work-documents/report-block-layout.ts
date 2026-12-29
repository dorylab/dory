'use client';

import { useLayoutEffect, useMemo, useState } from 'react';
import { createExtension, type BlockNoteEditor, type DefaultInlineContentSchema } from '@blocknote/core';
import type { WorkDocumentContent } from '@dory/shared/types/work-document';
import { isHistoryTransaction } from '@tiptap/pm/history';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';

import type { ReportBlockSchema, ReportStyleSchema } from '@/lib/work-documents/report-blocks';
import { reportColumns, reportLayoutItems, reportPairRatio, reportRows, type LayoutItem } from '@/lib/work-documents/report-layout';

import { reportCardClass, useDashboard } from './report-dashboard';

type Editor = BlockNoteEditor<ReportBlockSchema, DefaultInlineContentSchema, ReportStyleSchema>;
const emptyItems: LayoutItem[] = [];
const key = new PluginKey<DecorationSet>('reportLayout');

// Decorate the existing ProseMirror nodes. Rebuilding or moving DOM nodes when a
// card changes columns would discard the active selection and disrupt IME input.
export const reportBlockLayout = createExtension({
    key: 'reportLayout',
    // A click past the text puts the cursor at the end of the line. A second
    // Cmd+Right must not select the next atomic card and replace it on typing.
    keyboardShortcuts: {
        'Meta-ArrowRight': ({ editor }) => {
            const { empty, $head } = editor.prosemirrorState.selection;
            return empty && $head.parent.isTextblock && $head.parentOffset === $head.parent.content.size;
        },
    },
    prosemirrorPlugins: [
        new Plugin<DecorationSet>({
            key,
            state: {
                init: () => DecorationSet.empty,
                apply: (tr, previous) => tr.getMeta(key) ?? previous.map(tr.mapping, tr.doc),
            },
            props: { decorations: state => key.getState(state) },
        }),
    ],
});

function gridCells(items: LayoutItem[], unified: boolean) {
    const cells = new Map<string, { item: LayoutItem; order: number; attrs: Record<string, string> }>();
    for (const row of reportRows(items)) {
        const ratio = unified && reportPairRatio(row);
        for (const item of row) {
            const { placement, block } = item;
            const columns = reportColumns(item);
            const first = item === row[0];
            const order = cells.size * 2;
            const attrs: Record<string, string> = {
                'data-layout-block': placement.id,
                'data-span': String(placement.span ?? 4),
                'data-columns': String(columns),
                'data-row-start': String(first),
                class: block.visualId ? reportCardClass : 'min-w-0',
                style: `order: ${order}; --report-columns: ${columns};`,
            };
            // ProseMirror requires siblings. Two half tracks have the same total
            // available width (excluding the gutter) as the reader's nested pair.
            if (ratio) attrs['data-report-pair'] = (ratio === '3-2') === first ? 'wide' : 'narrow';
            cells.set(placement.id, { item, order, attrs });
        }
    }
    return cells;
}

function editorCells(layout: ReturnType<typeof reportLayoutItems>, nodeIds: string[][], items: LayoutItem[], unified: boolean) {
    const remaining = gridCells(items, unified);
    const byBlock = new Map<string, LayoutItem>();
    const hidden = new Set<string>();
    const attributes = new Map<string, Record<string, string>>();
    const orders = new Map<string, number>();
    nodeIds.forEach((ids, index) => {
        const id = layout.sourceIds[index];
        const cell = id && remaining.get(id);
        if (id) remaining.delete(id);
        for (const [i, blockId] of ids.entries()) {
            if (cell) {
                byBlock.set(blockId, cell.item);
                orders.set(blockId, cell.order);
                attributes.set(blockId, i === 0 ? cell.attrs : { ...cell.attrs, 'data-list-continuation': 'true' });
            } else {
                hidden.add(blockId);
            }
        }
    });
    return { byBlock, hidden, attributes, orders, remaining };
}

export function useReportBlockLayout(
    editor: Editor,
    content: WorkDocumentContent,
    nodeIds: string[][],
    grid = !!content.layouts?.unified || content.layouts?.defaultLayout === 'dashboard',
) {
    const unified = !!content.layouts?.unified;
    const layout = useMemo(() => reportLayoutItems(content, grid ? 'dashboard' : 'document'), [content, grid]);
    const dashboard = useDashboard(content, grid ? layout.items : emptyItems, 'preview');
    const items = useMemo(() => (grid ? dashboard.currentItems : layout.items.filter(item => !item.placement.hidden)), [grid, dashboard.currentItems, layout]);
    const cells = useMemo(() => editorCells(layout, nodeIds, items, unified), [layout, nodeIds, items, unified]);

    // Legacy dashboard-only placements have no editable MDX node. Keep them
    // outside the document and render them into non-editable widget hosts.
    const [hosts] = useState(() => new Map<string, HTMLElement>());
    const detached = useMemo(
        () =>
            Array.from(cells.remaining, ([id, { item, attrs }]) => {
                const host = hosts.get(id) ?? document.createElement('section');
                hosts.set(id, host);
                return { host, item, attrs };
            }),
        [cells, hosts],
    );

    useLayoutEffect(() => {
        const { doc } = editor.prosemirrorState;
        const root = doc.firstChild;
        if (!root) return;
        const decorations: Decoration[] = [];
        const hidden = new Map<string, ProseMirrorNode>();
        if (grid) decorations.push(Decoration.node(0, root.nodeSize, { class: unified ? 'report-layout-grid report-unified' : 'report-layout-grid' }));
        let order = -1;
        root.forEach((node, offset) => {
            const id = node.attrs.id;
            if (cells.hidden.has(id)) {
                hidden.set(id, node);
                decorations.push(Decoration.node(offset + 1, offset + 1 + node.nodeSize, { hidden: 'true' }));
            } else if (grid) {
                const position = cells.orders.get(id);
                if (position !== undefined) order = position + 1;
                // Newly split empty paragraphs don't have a Markdown node yet.
                const attrs = cells.attributes.get(id) ?? { style: `grid-column: 1 / -1; order: ${order}` };
                decorations.push(Decoration.node(offset + 1, offset + 1 + node.nodeSize, attrs));
            }
        });
        for (const { host, attrs } of detached) {
            for (const [name, value] of Object.entries(attrs)) host.setAttribute(name, value);
            if (!attrs['data-report-pair']) host.removeAttribute('data-report-pair');
            decorations.push(Decoration.widget(root.nodeSize - 1, host, { side: -1, ignoreSelection: true }));
        }
        const next = DecorationSet.create(doc, decorations);
        editor.transact(tr => {
            tr.setMeta(key, next).setMeta('addToHistory', false);
            if (hidden.size && hidden.has(editor.getTextCursorPosition().block.id)) {
                const first = editor.document.find(block => !cells.hidden.has(block.id));
                if (first) editor.setTextCursorPosition(first.id);
            }
        });
        // Browser selections can span invisible nodes on other pages. Editing
        // the visible page must not remove those blocks or link definitions.
        if (!hidden.size) return;
        return editor.onBeforeChange(({ tr }) => {
            if (!tr.docChanged || isHistoryTransaction(tr)) return;
            // Check only the protected nodes. During a split BlockNote has
            // not assigned the new paragraph a unique ID yet.
            let preserved = 0;
            tr.doc.firstChild?.forEach(node => {
                if (hidden.get(node.attrs.id)?.eq(node)) preserved++;
            });
            return preserved === hidden.size;
        });
    }, [editor, cells, detached, grid, unified]);
    return { dashboard: grid ? dashboard : undefined, byBlock: cells.byBlock, detached, definitions: layout.definitions };
}
