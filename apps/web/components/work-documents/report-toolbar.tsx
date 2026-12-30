'use client';

import { useEffect, useRef, useState, type ReactNode, type ReactElement } from 'react';
import { Button } from '@/registry/new-york-v4/ui/button';
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuLabel,
    DropdownMenuGroup,
    DropdownMenuRadioGroup,
    DropdownMenuRadioItem,
    DropdownMenuTrigger,
} from '@/registry/new-york-v4/ui/dropdown-menu';
import { Popover, PopoverContent, PopoverTrigger } from '@/registry/new-york-v4/ui/popover';
import { Input } from '@/registry/new-york-v4/ui/input';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/registry/new-york-v4/ui/tooltip';
import type { ReportLayout, WorkDocumentView, WorkVisual } from '@dory/shared/types/work-document';
import { ArrowLeft, ChevronDown, Download, MoreHorizontal, Plus, PenLine, Undo2 } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';

import { ReportShareButton } from './report-share';
import type { ReportMode } from '@/lib/work-documents/report-blocks';

type Props = {
    layout?: ReportLayout;
    presentationControl?: ReactNode;
    refresh?: ReactNode;
    moreActions?: ReactNode;
    pending?: boolean;
    canUndo?: boolean;
    onUndo?: () => void;
    mode: ReportMode;
    onMode: (mode: ReportMode) => void;
    document: WorkDocumentView;
    standalone: boolean;
    historical: boolean;
    editing: boolean;
    dirty: boolean;
    saving: boolean;
    saveError: boolean;
    unavailable: boolean;
    disabled: boolean;
    onCancel: () => void;
    canEdit: boolean;
    canWork: boolean;
    canExport: boolean;
    versions: Array<{ revision: number; version?: number; sourceChatId?: string | null; source: string; createdAt: string }>;
    latestRevision?: number;
    onOpenWorkspace?: () => void;
    workspaceAvailable: boolean;
    onBack: () => void;
    onContinue: () => void;
    onEdit: () => void;
    onTitle: (title: string) => void;
    onSourceChat: (chatId: string) => void;
    onVersion: (revision: number | null) => void;
    onExport: (format: 'html' | 'pdf' | 'markdown' | 'mdx') => void;
    editorReady: boolean;
    onInsert: (type: WorkVisual['type']) => void;
};
function IconHint({ label, children }: { label: string; children: ReactElement }) {
    return (
        <Tooltip>
            <TooltipTrigger render={children} />
            <TooltipContent side="bottom">{label}</TooltipContent>
        </Tooltip>
    );
}
export function ReportToolbar(p: Props) {
    const host = useRef<HTMLElement>(null);
    const [compact, setCompact] = useState(false);
    useEffect(() => {
        if (!host.current) return;
        const observer = new ResizeObserver(entries => setCompact(entries[0].target.getBoundingClientRect().width < 820));
        observer.observe(host.current);
        return () => observer.disconnect();
    }, []);
    const t = useTranslations('WorkDocuments');
    const u = useTranslations('UnifiedReport');
    const layoutT = useTranslations('ReportLayouts');
    const r = useTranslations('WorkDocuments.Report');
    const locale = useLocale();
    const days = new Map<string, Props['versions']>();
    for (const entry of p.versions) {
        const day = new Date(entry.createdAt).toLocaleDateString(locale, { dateStyle: 'medium' });
        const entries = days.get(day);
        if (entries) entries.push(entry);
        else days.set(day, [entry]);
    }
    const exports = (
        <>
            <DropdownMenuGroup>
                <DropdownMenuLabel>
                    {p.document.content.layouts?.unified ? '' : layoutT(p.layout ?? 'document') + ' · '}v{p.document.version ?? p.document.revision}
                </DropdownMenuLabel>
            </DropdownMenuGroup>
            <DropdownMenuItem onClick={() => p.onExport('html')}>HTML</DropdownMenuItem>
            <DropdownMenuItem onClick={() => p.onExport('pdf')}>{t('ExportPdf')}</DropdownMenuItem>
            <DropdownMenuItem onClick={() => p.onExport('markdown')}>{t('ExportMarkdown')}</DropdownMenuItem>
            <DropdownMenuItem onClick={() => p.onExport('mdx')}>Dory MDX ZIP</DropdownMenuItem>
        </>
    );
    const workspace = p.onOpenWorkspace && (
        <Button className="h-7 px-2 text-xs" size="sm" variant="ghost" disabled={p.disabled || p.unavailable || !p.workspaceAvailable} onClick={p.onOpenWorkspace}>
            {t('ConnectedWorkspace.OpenWorkspace')}
        </Button>
    );
    const followUp = (
        <Button className="h-7 px-2 text-xs" size="sm" variant="ghost" disabled={p.disabled || !p.canWork} onClick={p.onContinue}>
            {t('Continue')}
        </Button>
    );
    const returnToBlocks = p.mode === 'source' && (
        <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" disabled={p.saving || !p.canEdit} onClick={() => p.onMode('blocks')}>
            {r('BlockMode')}
        </Button>
    );
    const cancel = (
        <Button size="sm" className="h-7 px-2 text-xs" variant="ghost" disabled={p.saving} onClick={p.onCancel}>
            {t('Resources.Cancel')}
        </Button>
    );
    return (
        <header ref={host} className="report-toolbar sticky top-0 z-20 mb-4 flex h-11 shrink-0 items-center gap-1.5 border-b bg-background px-3" data-testid="report-toolbar">
            {p.standalone && (
                <IconHint label={t('BackToReports')}>
                    <Button size="icon" variant="ghost" className="size-7 shrink-0" aria-label={t('BackToReports')} onClick={p.onBack}>
                        <ArrowLeft className="size-3.5" />
                    </Button>
                </IconHint>
            )}
            <div className="flex min-w-0 flex-1 items-center gap-2">
                <div className={p.editing ? 'w-full min-w-0 max-w-md' : 'min-w-0'}>
                    {p.editing ? (
                        <Input
                            className="h-7 border-transparent px-2 text-sm shadow-none hover:border-input focus-visible:border-input md:text-sm"
                            aria-label={t('Title')}
                            value={p.document.title}
                            maxLength={160}
                            onChange={event => p.onTitle(event.target.value)}
                        />
                    ) : (
                        <h1 className="truncate text-sm font-medium" title={p.document.title}>
                            {p.document.title}
                        </h1>
                    )}
                </div>
            </div>

            {p.document.archivedAt && <span className="report-toolbar-secondary text-xs text-muted-foreground">{t('Archived')}</span>}
            {p.editing && !compact && (
                <span role="status" aria-live="polite" className={p.saveError ? 'report-save-error text-xs text-destructive' : 'whitespace-nowrap text-xs text-muted-foreground'}>
                    {p.saveError ? r('SaveFailedShort') : p.saving ? t('Saving') : p.pending ? t('Analysis.Saving') : p.dirty ? t('Analysis.Saved') : t('Saved')}
                </span>
            )}
            {!p.editing && !compact && p.refresh && (
                <div className="flex items-center gap-0.5">
                    <time className="whitespace-nowrap text-xs text-muted-foreground" dateTime={p.document.updatedAt} title={new Date(p.document.updatedAt).toLocaleString(locale)}>
                        {new Date(p.document.updatedAt).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })}
                    </time>
                    {p.refresh}
                </div>
            )}
            {!p.historical && !p.editing && (
                <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" disabled={!p.canEdit || p.disabled || p.unavailable} onClick={() => p.onMode('blocks')}>
                    <PenLine className="size-3.5" />
                    {u('edit')}
                </Button>
            )}
            {!compact && workspace}
            {!compact && followUp}
            {!compact && p.presentationControl}
            {p.editing && (
                <>
                    {p.canUndo && (
                        <Button size="icon" variant="ghost" aria-label={u('undo')} title={u('undo')} className="size-7" disabled={p.saving} onClick={p.onUndo}>
                            <Undo2 className="size-3.5" />
                        </Button>
                    )}
                    {!compact && returnToBlocks}
                    <DropdownMenu>
                        <DropdownMenuTrigger
                            render={
                                <Button
                                    size="icon"
                                    variant="ghost"
                                    className="size-7"
                                    disabled={!p.editorReady}
                                    data-report-insert
                                    aria-label={r('InsertComponent')}
                                    title={r('InsertComponent')}
                                />
                            }
                        >
                            <Plus className="size-3.5" />
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                            {(['metric', 'chart', 'table'] as const).map(type => (
                                <DropdownMenuItem key={type} onClick={() => p.onInsert(type)}>
                                    {r(type === 'metric' ? 'Metric' : type === 'chart' ? 'Chart' : 'Table')}
                                </DropdownMenuItem>
                            ))}
                        </DropdownMenuContent>
                    </DropdownMenu>
                    {!compact && cancel}
                    <Button size="sm" className="h-7 px-2 text-xs" disabled={!p.canEdit || p.saving || p.disabled} onClick={p.onEdit}>
                        {p.saving ? t('Saving') : t('Save')}
                    </Button>
                </>
            )}
            {!p.editing && !p.unavailable && !p.dirty && !p.document.archivedAt && <ReportShareButton compact={compact} document={p.document} layout={p.layout ?? 'document'} />}
            <Popover>
                <PopoverTrigger render={<Button size="icon" className="size-7 shrink-0" variant="ghost" data-report-more aria-label={r('More')} title={r('More')} />}>
                    <MoreHorizontal className="size-3.5" />
                </PopoverTrigger>
                <PopoverContent
                    align="end"
                    className="flex w-56 flex-col gap-0.5 p-1.5 [&>button]:h-8 [&>button]:w-full [&>button]:justify-start [&>button]:px-2 [&>button]:text-sm"
                >
                    {compact && (
                        <>
                            {workspace}
                            {followUp}
                            {p.presentationControl}
                            {p.refresh}
                            {p.editing && (
                                <>
                                    {returnToBlocks}
                                    {cancel}
                                </>
                            )}
                        </>
                    )}
                    <DropdownMenu>
                        <DropdownMenuTrigger
                            render={
                                <Button
                                    className="report-status h-6 max-w-40 shrink-0 gap-1 px-1.5 text-[11px]"
                                    variant="ghost"
                                    size="sm"
                                    disabled={p.unavailable}
                                    aria-label={r('VersionMenu')}
                                />
                            }
                        >
                            <span className="truncate">{r('VersionMenu')}</span>
                            <ChevronDown className="size-3 shrink-0" />
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="max-h-[70dvh] max-w-[calc(100vw-2rem)] overflow-y-auto">
                            <DropdownMenuRadioGroup
                                value={String(p.document.revision)}
                                onValueChange={value => p.onVersion(value === String(p.latestRevision) ? null : Number(value))}
                            >
                                {[...days].map(([day, entries]) => (
                                    <DropdownMenuGroup key={day}>
                                        <DropdownMenuLabel>{day}</DropdownMenuLabel>
                                        {entries.map(item => (
                                            <div key={item.revision}>
                                                <DropdownMenuRadioItem value={String(item.revision)}>
                                                    {new Date(item.createdAt).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })} ·{' '}
                                                    {t(
                                                        `VersionHistory.${item.source === 'agent' ? 'Agent' : item.source === 'workspace' ? 'Workspace' : item.source === 'restore' ? 'Restored' : item.source === 'baseline' ? 'Baseline' : 'User'}`,
                                                    )}{' '}
                                                    · v{item.version ?? item.revision}
                                                    {item.revision === p.latestRevision && ` · ${t('VersionHistory.Latest')}`}
                                                </DropdownMenuRadioItem>
                                                {p.canWork && item.sourceChatId && (
                                                    <DropdownMenuItem onClick={() => p.onSourceChat(item.sourceChatId!)}>{t('VersionHistory.OpenChat')}</DropdownMenuItem>
                                                )}
                                            </div>
                                        ))}
                                    </DropdownMenuGroup>
                                ))}
                            </DropdownMenuRadioGroup>
                        </DropdownMenuContent>
                    </DropdownMenu>

                    {p.moreActions}
                    <DropdownMenu>
                        <DropdownMenuTrigger render={<Button variant="ghost" disabled={!p.canExport} />}>
                            <Download className="size-3.5" />
                            {t('Export')}
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">{exports}</DropdownMenuContent>
                    </DropdownMenu>
                </PopoverContent>
            </Popover>
        </header>
    );
}
