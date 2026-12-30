'use client';

import { SmartCodeBlock } from '@/components/@dory/ui/code-block/code-block';
import { createPortal } from 'react-dom';
import { Component, Suspense, createContext, useCallback, useContext, useEffect, useImperativeHandle, useMemo, useRef, useState, type ReactNode, type Ref } from 'react';
import { BlockNoteSchema, filterSuggestionItems, type BlockNoteEditor, type DefaultInlineContentSchema } from '@blocknote/core';
import { en, es, ja, zh } from '@blocknote/core/locales';
import { SideMenuExtension } from '@blocknote/core/extensions';
import {
    BasicTextStyleButton,
    BlockTypeSelect,
    CreateLinkButton,
    AddBlockButton,
    DragHandleButton,
    DragHandleMenu,
    FormattingToolbar,
    FormattingToolbarController,
    RemoveBlockItem,
    SideMenu,
    SideMenuController,
    SuggestionMenuController,
    createReactBlockSpec,
    getDefaultReactSlashMenuItems,
    useBlockNoteEditor,
    useComponentsContext,
    useCreateBlockNote,
    useExtensionState,
} from '@blocknote/react';
import { BlockNoteView } from '@blocknote/shadcn';
import type { ReportEvidenceGroup, WorkDocumentContent, WorkVisual } from '@dory/shared/types/work-document';
import { Button } from '@/registry/new-york-v4/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/registry/new-york-v4/ui/dropdown-menu';
import { useLocale, useTranslations } from 'next-intl';
import { useTheme } from 'next-themes';

import { reconcileReportEvidenceGroups } from '@/lib/work-documents/evidence-groups';
import { reportBlocksFromMdx, serializeReportBlocks, type ReportBlockSchema, type ReportStyleSchema } from '@/lib/work-documents/report-blocks';
import { reportSourceBlockConfig, reportStyleSpecs, reportTextBlockSpecs, reportVisualBlockConfig } from '@/lib/work-documents/report-block-schema';
import type { LayoutItem } from '@/lib/work-documents/report-layout';
import { ReportBlockView, ReportVisual } from './report-body';
import { DashboardCard, type VisualSelection } from './report-dashboard';
import { reportBlockLayout, useReportBlockLayout } from './report-block-layout';
import { ReportEvidenceDialog } from './report-evidence-editor';
import '@blocknote/shadcn/style.css';

export type ReportBlockEditorHandle = {
    requestLeave: () => boolean;
    resetInsertionAnchor: () => void;
    insertVisual: (visual: WorkVisual, visuals: WorkVisual[]) => void;
};
type ReportEditor = BlockNoteEditor<ReportBlockSchema, DefaultInlineContentSchema, ReportStyleSchema>;
type Block = ReportEditor['document'][number];
const groupLinkPrefix = 'dory://evidence-group/';
function evidenceTarget(block?: Block) {
    if (!block || !(block.type === 'paragraph' || block.type === 'quote' || block.type === 'bulletListItem' || block.type === 'numberedListItem')) return;
    const prose = block.content.filter(item => item.type !== 'link' || !item.href.startsWith(groupLinkPrefix));
    const text = prose
        .map(item => (item.type === 'text' ? item.text : item.content.map(span => span.text).join('')))
        .join('')
        .trim();
    if (!text) return;
    const marker = block.content.find(item => item.type === 'link' && item.href.startsWith(groupLinkPrefix));
    return { blockId: block.id, text, groupId: marker?.type === 'link' ? marker.href.slice(groupLinkPrefix.length) : undefined, prose };
}
type EvidenceTarget = NonNullable<ReturnType<typeof evidenceTarget>>;
type Context = {
    suspended?: boolean;
    layout: ReturnType<typeof useReportBlockLayout>;
    renderActions?: (visual: WorkVisual, placementId?: string, selection?: VisualSelection) => ReactNode;
    content: WorkDocumentContent;
    edit: (visual: WorkVisual) => void;
    source: () => void;
    manageEvidence: (target: EvidenceTarget) => void;
};
const ReportContext = createContext<Context | null>(null);
function EditorVisual({ visualId, item }: { visualId: string; item?: LayoutItem }) {
    const { content, layout, renderActions, edit } = useContext(ReportContext)!;
    const t = useTranslations('WorkDocuments.BlockEditor');
    const visual = content.visuals.find(candidate => candidate.id === visualId);
    const evidence = content.evidence.find(candidate => candidate.artifactId === visual?.evidenceId);
    if (!visual) return <p role="alert">{t('SourceOnly')}</p>;
    if (!evidence)
        return (
            <Button variant="outline" onClick={() => edit(visual)}>
                {t('Configure', { title: visual.title })}
            </Button>
        );
    const actions = (selection?: VisualSelection) =>
        renderActions && (
            <div className={layout.dashboard ? 'absolute right-0 top-0 z-10' : 'absolute right-14 top-2 z-20'} onMouseDown={event => event.stopPropagation()}>
                {renderActions(visual, item?.placement.id, selection)}
            </div>
        );
    return (
        <div className="relative w-full min-w-0" contentEditable={false}>
            <Suspense fallback={<p role="status">{visual.title}</p>}>
                {item && layout.dashboard ? (
                    <DashboardCard
                        key={JSON.stringify([layout.dashboard.active, evidence.artifactId])}
                        item={item}
                        state={layout.dashboard}
                        visual={visual}
                        actions={actions}
                        onEditComponent={edit}
                    />
                ) : (
                    <>
                        {actions()}
                        <ReportVisual content={content} visual={visual} evidence={evidence} onEditComponent={() => edit(visual)} />
                    </>
                )}
            </Suspense>
        </div>
    );
}
const VisualBlock = createReactBlockSpec(reportVisualBlockConfig, {
    render: function ReportVisualBlock({ block }) {
        const { suspended, layout } = useContext(ReportContext)!;
        const item = layout.byBlock.get(block.id);
        if (suspended || (layout.dashboard && !item)) return null;
        return <EditorVisual visualId={block.props.visualId} item={item} />;
    },
});
const SourceBlock = createReactBlockSpec(reportSourceBlockConfig, {
    render: function ReportSourceBlock({ block }) {
        const context = useContext(ReportContext)!;
        const t = useTranslations('WorkDocuments.BlockEditor');
        const item = context.layout.byBlock.get(block.id);
        if (item)
            return (
                <div contentEditable={false} className="group relative w-full min-w-0">
                    <ReportBlockView content={context.content} block={item.block} definitions={context.layout.definitions} />
                    <Button size="sm" variant="outline" onClick={context.source} className="absolute top-0 right-0 opacity-0 group-hover:opacity-100 focus-visible:opacity-100">
                        {t('OpenSource')}
                    </Button>
                </div>
            );
        return (
            <div contentEditable={false} className="w-full rounded border bg-muted p-3 text-sm">
                <p className="text-muted-foreground">{t('SourceOnly')}</p>
                <SmartCodeBlock value={block.props.source} type="markdown" maxHeightClassName="max-h-60" />
                <Button size="sm" variant="outline" onClick={context.source}>
                    {t('OpenSource')}
                </Button>
            </div>
        );
    },
});
// Reuse BlockNote's plain-text schema, language metadata and shortcuts. Only
// the node view changes, so editing does not replace the ProseMirror history.
const nativeCode = reportTextBlockSpecs.codeBlock;
const ReportCode = createReactBlockSpec(
    nativeCode.config,
    {
        meta: nativeCode.implementation.meta,
        parse: nativeCode.implementation.parse,
        parseContent: nativeCode.implementation.parseContent,
        render: function ReportCodeBlock({ block, contentRef }) {
            return (
                <SmartCodeBlock
                    className="w-full"
                    variant="bare"
                    type={block.props.language.includes('sql') ? 'sql' : 'auto'}
                    contentRef={contentRef}
                    value={block.content.map(token => token.text).join('')}
                />
            );
        },
        toExternalHTML: function ExternalCode({ contentRef }) {
            return <SmartCodeBlock.Content contentRef={contentRef} clipboard />;
        },
    },
    nativeCode.extensions,
);

const schema = BlockNoteSchema.create({
    blockSpecs: {
        ...reportTextBlockSpecs,
        codeBlock: ReportCode(),
        reportVisual: VisualBlock(),
        reportSource: SourceBlock(),
    },
    styleSpecs: reportStyleSpecs,
});
const dictionaries = { en, es, ja, zh };
function BlockActions() {
    const editor = useBlockNoteEditor<ReportBlockSchema, DefaultInlineContentSchema, ReportStyleSchema>();
    const components = useComponentsContext()!;
    const t = useTranslations('WorkDocuments.BlockEditor');
    const blockId = useExtensionState(SideMenuExtension, { editor, selector: state => state?.blockId });
    const { manageEvidence } = useContext(ReportContext)!;
    const evidenceT = useTranslations('WorkDocuments.Evidence');
    const target = blockId && evidenceTarget(editor.getBlock(blockId));
    return (
        <DragHandleMenu>
            {target && <components.Generic.Menu.Item onClick={() => manageEvidence(target)}>{evidenceT('Manage')}</components.Generic.Menu.Item>}
            <components.Generic.Menu.Item
                onClick={() => {
                    if (blockId) editor.moveBlocksUp(blockId);
                }}
            >
                {t('MoveUp')}
            </components.Generic.Menu.Item>
            <components.Generic.Menu.Item
                onClick={() => {
                    if (blockId) editor.moveBlocksDown(blockId);
                }}
            >
                {t('MoveDown')}
            </components.Generic.Menu.Item>
            <RemoveBlockItem>{t('Delete')}</RemoveBlockItem>
        </DragHandleMenu>
    );
}
function ReportSideMenu() {
    return (
        <SideMenu>
            <div className="flex flex-col items-center rounded bg-background text-muted-foreground">
                <DragHandleButton dragHandleMenu={BlockActions} />
                <AddBlockButton />
            </div>
        </SideMenu>
    );
}
function ReportFormattingToolbar() {
    return (
        <FormattingToolbar>
            <BlockTypeSelect />
            {(['bold', 'italic', 'strike', 'code'] as const).map(style => (
                <BasicTextStyleButton key={style} basicTextStyle={style} />
            ))}
            <CreateLinkButton />
        </FormattingToolbar>
    );
}
type ReportBlockEditorProps = {
    layoutControl?: ReactNode;
    suspended?: boolean;
    renderActions?: Context['renderActions'];
    ref?: Ref<ReportBlockEditorHandle>;
    content: WorkDocumentContent;
    documentId?: string;
    displayEvidence: WorkDocumentContent['evidence'];
    onEvidenceChange: (content: WorkDocumentContent) => void;
    onChange: (body: string, visuals: WorkVisual[], pageId?: string) => void;
    onInsert: (type: WorkVisual['type']) => void;
    onEdit: (visual: WorkVisual) => void;
    onSource: () => void;
};

class BlockEditorBoundary extends Component<{ children: ReactNode; fallback: ReactNode }, { failed: boolean }> {
    state = { failed: false };
    static getDerivedStateFromError() {
        return { failed: true };
    }
    render() {
        return this.state.failed ? this.props.fallback : this.props.children;
    }
}

export default function ReportBlockEditor(props: ReportBlockEditorProps) {
    const t = useTranslations('WorkDocuments.BlockEditor');
    return (
        <BlockEditorBoundary
            fallback={
                <div role="alert" className="space-y-3 rounded border bg-muted p-4 text-sm">
                    <p>{t('InitializationFailed')}</p>
                    <Button variant="outline" size="sm" onClick={props.onSource}>
                        {t('OpenSource')}
                    </Button>
                </div>
            }
        >
            <ReportBlockEditorSurface {...props} />
        </BlockEditorBoundary>
    );
}

function ReportBlockEditorSurface({
    ref,
    content,
    documentId,
    displayEvidence,
    onChange,
    onEvidenceChange,
    onInsert,
    onEdit,
    onSource,
    layoutControl,
    renderActions,
    suspended,
}: ReportBlockEditorProps) {
    const t = useTranslations('WorkDocuments.BlockEditor');
    const evidenceT = useTranslations('WorkDocuments.Evidence');
    const locale = useLocale();
    const { resolvedTheme } = useTheme();
    const lastBody = useRef(content.body ?? '');
    const [initial] = useState(() => reportBlocksFromMdx(content.body ?? '', content.visuals));
    const [nodeIds, setNodeIds] = useState(() => initial.fragments.filter(fragment => fragment.source).map(fragment => fragment.ids));
    const serialize = useCallback(
        (blocks: Block[], visuals: WorkVisual[]) => {
            const result = serializeReportBlocks(blocks, initial, visuals);
            setNodeIds(result.nodeIds);
            return result.body;
        },
        [initial],
    );
    const anchor = useRef<string | null>(null);
    const [error, setError] = useState('');
    const [menuTarget, setMenuTarget] = useState<EvidenceTarget>();
    const [editingEvidence, setEditingEvidence] = useState<EvidenceTarget>();
    const [evidenceError, setEvidenceError] = useState('');
    const manageEvidence = (target: EvidenceTarget) => {
        setEvidenceError('');
        setEditingEvidence(target);
    };
    const editor: ReportEditor = useCreateBlockNote({
        schema,
        extensions: [reportBlockLayout],
        defaultStyles: false,
        trailingBlock: false,
        initialContent: initial.blocks,
        dictionary: dictionaries[locale as keyof typeof dictionaries] ?? en,
        tables: { splitCells: false, cellBackgroundColor: false, cellTextColor: false, headers: false },
        links: { onClick: () => {}, isValidLink: href => /^(https?:\/\/|mailto:|#|dory:\/\/(?:evidence|evidence-group)\/[a-zA-Z0-9_-]+$)/i.test(href) },
        domAttributes: { editor: { role: 'textbox', 'aria-label': t('Body'), 'aria-multiline': 'true' } },
    });
    const display = useMemo(() => ({ ...content, evidence: displayEvidence }), [content, displayEvidence]);
    const layout = useReportBlockLayout(editor, display, nodeIds);
    const pageId = layout.dashboard?.activeTab?.id;
    const latest = useRef({ content, onChange, pageId });
    latest.current = { content, onChange, pageId };
    useEffect(
        () =>
            editor.onChange(() => {
                try {
                    const body = serialize(editor.document, latest.current.content.visuals);
                    setError('');
                    if (body === lastBody.current) return;
                    lastBody.current = body;
                    latest.current.onChange(body, latest.current.content.visuals, latest.current.pageId);
                } catch (err) {
                    setError(err instanceof Error ? err.message : String(err));
                }
            }),
        [editor, serialize],
    );
    // ReportEditor remounts the surface for Source edits. Save acknowledgements
    // update metadata only; never replace the document, caret or undo history.
    useImperativeHandle(
        ref,
        () => ({
            requestLeave: () => !error,
            resetInsertionAnchor: () => {
                anchor.current = null;
            },
            insertVisual: (visual, visuals) => {
                latest.current = { ...latest.current, content: { ...latest.current.content, visuals } };
                const target = anchor.current && editor.getBlock(anchor.current) ? anchor.current : editor.getTextCursorPosition().block.id;
                editor.insertBlocks([{ type: 'reportVisual', props: { visualId: visual.id } }], target, 'after');
                anchor.current = null;
            },
        }),
        [editor, error],
    );
    const applyEvidence = (references: ReportEvidenceGroup['references'], reviewed: boolean) => {
        if (!editingEvidence) return;
        const target = evidenceTarget(editor.getBlock(editingEvidence.blockId));
        if (!target || target.groupId !== editingEvidence.groupId) {
            setEvidenceError(evidenceT('FixBodyFirst'));
            return;
        }
        try {
            const next = editor.transact(() => {
                const id = target.groupId ?? `evidence_${crypto.randomUUID().replaceAll('-', '')}`;
                if (references.length && !target.groupId) {
                    editor.updateBlock(target.blockId, { content: [...target.prose, ' ', { type: 'link', href: groupLinkPrefix + id, content: 'Evidence' }] });
                } else if (!references.length && target.groupId) {
                    editor.updateBlock(target.blockId, { content: target.prose });
                }
                const body = serialize(editor.document, content.visuals);
                const groups = (content.evidenceGroups ?? []).filter(group => group.id !== id);
                if (references.length) groups.push({ id, references });
                const reviewedIds = (content.reviewedEvidenceGroupIds ?? []).filter(groupId => groupId !== id);
                if (reviewed && references.length) reviewedIds.push(id);
                const evidenceGroups = reconcileReportEvidenceGroups(content, body, groups, reviewedIds);
                // The block change event must not emit a second draft without the new references.
                lastBody.current = body;
                return { ...content, body, evidenceGroups, reviewedEvidenceGroupIds: reviewedIds };
            });
            onEvidenceChange(next);
            setEditingEvidence(undefined);
        } catch (err) {
            setEvidenceError(err instanceof Error ? err.message : String(err));
        }
    };
    const items = () => [
        ...getDefaultReactSlashMenuItems(editor),
        ...(['metric', 'chart', 'table'] as const).map(type => ({
            title: t(type),
            group: t('InsertBlock'),
            onItemClick: () => {
                anchor.current = editor.getTextCursorPosition().block.id;
                onInsert(type);
            },
        })),
    ];
    return (
        <ReportContext.Provider
            value={{
                content: display,
                layout,
                edit: onEdit,
                source: onSource,
                manageEvidence,
                suspended,
                renderActions,
            }}
        >
            <div data-testid="report-block-editor" className="report-blocknote min-w-0">
                <div role="toolbar" aria-label={t('Formatting')} className="mb-3 flex flex-wrap gap-1 border-b pb-2">
                    <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() => {
                            editor.undo();
                            editor.focus();
                        }}
                    >
                        {t('Undo')}
                    </Button>
                    <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() => {
                            editor.redo();
                            editor.focus();
                        }}
                    >
                        {t('Redo')}
                    </Button>
                    <DropdownMenu>
                        <DropdownMenuTrigger render={<Button type="button" size="sm" variant="ghost" />}>{t('InsertBlock')}</DropdownMenuTrigger>
                        <DropdownMenuContent>
                            {items().map(item => (
                                <DropdownMenuItem key={item.title} onClick={item.onItemClick}>
                                    {item.title}
                                </DropdownMenuItem>
                            ))}
                        </DropdownMenuContent>
                    </DropdownMenu>
                    <DropdownMenu onOpenChange={open => open && setMenuTarget(evidenceTarget(editor.getTextCursorPosition().block))}>
                        <DropdownMenuTrigger render={<Button type="button" size="sm" variant="ghost" />}>{t('BlockActions')}</DropdownMenuTrigger>
                        <DropdownMenuContent>
                            {menuTarget && <DropdownMenuItem onClick={() => manageEvidence(menuTarget)}>{evidenceT('Manage')}</DropdownMenuItem>}
                            <DropdownMenuItem onClick={() => editor.moveBlocksUp()}>{t('MoveUp')}</DropdownMenuItem>
                            <DropdownMenuItem onClick={() => editor.moveBlocksDown()}>{t('MoveDown')}</DropdownMenuItem>
                            <DropdownMenuItem onClick={() => editor.removeBlocks([editor.getTextCursorPosition().block])}>{t('Delete')}</DropdownMenuItem>
                        </DropdownMenuContent>
                    </DropdownMenu>
                    {layoutControl}
                </div>
                {error && (
                    <p role="alert" className="text-sm text-destructive">
                        {error}
                    </p>
                )}
                {!suspended && layout.dashboard?.toolbar()}
                {!suspended &&
                    layout.detached.map(
                        ({ item, host }) => item.block.visualId && createPortal(<EditorVisual visualId={item.block.visualId} item={item} />, host, item.placement.id),
                    )}
                <BlockNoteView editor={editor} theme={resolvedTheme === 'dark' ? 'dark' : 'light'} formattingToolbar={false} sideMenu={false} slashMenu={false}>
                    <FormattingToolbarController formattingToolbar={ReportFormattingToolbar} />
                    {/* Closing animations clone inert menu HTML; remove it immediately when the report scrolls. */}
                    <SideMenuController
                        sideMenu={ReportSideMenu}
                        floatingUIOptions={{ useFloatingOptions: { middleware: [] }, useTransitionStylesProps: { duration: 0 }, useTransitionStatusProps: { duration: 0 } }}
                    />
                    <SuggestionMenuController triggerCharacter="/" getItems={async query => filterSuggestionItems(items(), query)} />
                </BlockNoteView>
            </div>
            {editingEvidence && (
                <ReportEvidenceDialog
                    content={content}
                    text={editingEvidence.text}
                    groupId={editingEvidence.groupId}
                    error={evidenceError}
                    documentId={documentId}
                    onClose={() => setEditingEvidence(undefined)}
                    onApply={applyEvidence}
                />
            )}
        </ReportContext.Provider>
    );
}
