'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { SqlHandoffPreview, SqlHandoffRun } from '@dory/shared/types/sql-handoff';
import type { editor } from 'monaco-editor';
import { createContext, useContext, useRef, useState } from 'react';
import { useParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import dynamic from 'next/dynamic';
import { CodeXml, Play, X } from 'lucide-react';

import { useOrganizationId } from '@/app/(app)/[organization]/components/organization-context';
import { executeActionClient } from '@/lib/actions/client';
import { querySnapshotOptions } from '@/lib/agent-runs/query-snapshot';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Checkbox } from '@/registry/new-york-v4/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/registry/new-york-v4/ui/dialog';
import { SqlRevision } from './sql-revision';
import { refreshCandidates, useCandidateAccess } from '@/components/knowledge/candidate-client';
import { SqlCandidate } from '@/components/knowledge/memory-suggestion';

const MonacoEditor = dynamic(() => import('@/components/@dory/ui/monaco-editor'), { ssr: false });

export const WorkSqlContext = createContext<{ chatId: string; disabled: boolean; attach: (preview: SqlHandoffPreview) => void; remove: () => void } | null>(null);
export const WorkSqlMessage = createContext<string | undefined>(undefined);

export function useHandoffError() {
    const t = useTranslations('SqlHandoff');
    return (e: unknown) => {
        const detail = e instanceof Error ? e.message : '';
        if (detail.includes('SQL_HANDOFF_NO_CHAT')) return t('NoChat');
        if (detail.includes('SQL_HANDOFF_FORBIDDEN') || (e && typeof e === 'object' && 'status' in e && e.status === 403)) return t('Forbidden');
        if (detail.includes('SQL_HANDOFF_STALE') || (e && typeof e === 'object' && 'status' in e && [404, 409].includes(Number(e.status)))) return t('Stale');
        return detail || t('Unavailable');
    };
}

export function SqlHandoffPreviewCard({ preview, expanded = false }: { preview: SqlHandoffPreview; expanded?: boolean }) {
    const t = useTranslations('SqlHandoff');
    return (
        <details className="min-w-0 rounded-lg border bg-card p-3 text-xs" open={expanded}>
            <summary className="cursor-pointer break-words font-medium">
                <CodeXml className="mx-1 inline size-4" />
                {t('Attachment', { count: preview.evidence.items.length })}
                <span className="ml-2 text-muted-foreground">{t('Target', { title: preview.chatTitle || t('Untitled') })}</span>
            </summary>
            {preview.evidence.items.map(item => (
                <section key={item.result.resultSetId} className="mt-3 grid min-w-0 gap-2">
                    <div className="break-words font-medium">
                        {item.title} · {t('Result', { index: item.result.setIndex + 1, count: item.result.rowCount })}
                    </div>
                    <div className="break-words text-muted-foreground">
                        {[item.result.database, new Date(item.executedAt).toLocaleString(), item.columns.join(', ')].filter(Boolean).join(' · ')}
                    </div>
                    <SqlRevision before={item.original.sql} after={item.result.sql} />
                </section>
            ))}
        </details>
    );
}

export function useSqlHandoffPreview(chatId: string | null, handoffId?: string) {
    const organizationId = useOrganizationId();
    return useQuery({
        queryKey: ['sql-handoff', organizationId, chatId, handoffId],
        enabled: !!chatId && !!handoffId,
        retry: false,
        queryFn: ({ signal }) => executeActionClient<SqlHandoffPreview>('work.getSqlHandoff', { chatId, handoffId }, { organizationId, signal }),
    });
}

export function SqlHandoffAttachment({ preview, error, onRemove, disabled }: { preview?: SqlHandoffPreview; error: unknown; onRemove: () => void; disabled: boolean }) {
    const t = useTranslations('SqlHandoff');
    const errorMessage = useHandoffError();
    return (
        <div className="flex min-w-0 items-start gap-1 p-2" data-testid="sql-handoff-attachment">
            <div className="min-w-0 flex-1">
                {error ? (
                    <p role="alert" className="p-2 text-sm text-destructive">
                        {errorMessage(error)}
                    </p>
                ) : preview ? (
                    <SqlHandoffPreviewCard preview={preview} />
                ) : (
                    <p role="status" className="p-2 text-sm">
                        {t('Checking')}
                    </p>
                )}
                <p className="px-1 pt-1 text-xs text-muted-foreground">{t('Reason')}</p>
            </div>
            <Button type="button" size="icon" variant="ghost" aria-label={t('Remove')} disabled={disabled} onClick={onRemove}>
                <X className="size-4" />
            </Button>
        </div>
    );
}

/** Both the conversation tool and the Resources pane point to the same query snapshot. */
export function EditWorkQuery({ workId, sessionId, open, resultSetId, label }: { workId: string; sessionId: string; open: boolean; resultSetId?: string; label?: string }) {
    const context = useContext(WorkSqlContext);
    const sourceMessageId = useContext(WorkSqlMessage);
    const t = useTranslations('SqlHandoff');
    const { organization } = useParams<{ organization: string }>();
    const [selected, setSelected] = useState<string | null>(null);
    const query = useQuery({ ...querySnapshotOptions(organization, workId), enabled: !!context && open });
    const execution = query.data?.sessions.find(row => row.session.sessionId === sessionId);
    if (!context || !open) return null;
    if (!execution || execution.session.status !== 'success' || execution.session.tabId?.startsWith('handoff_'))
        return resultSetId && !query.isPending ? <span className="text-xs text-muted-foreground">{t('Stale')}</span> : null;
    const options = execution.queryResultSets.filter(
        set => (!resultSetId || set.resultSetId === resultSetId) && set.resultSetId && set.sqlText && (!set.status || set.status === 'success'),
    );
    if (resultSetId && !options.length) return <span className="text-xs text-muted-foreground">{t('Stale')}</span>;
    const chosen = options.find(set => set.resultSetId === selected);
    return (
        <div className="flex flex-wrap gap-1">
            {options.map(set => (
                <Button type="button" key={set.resultSetId} variant="outline" size="sm" disabled={context.disabled} onClick={() => setSelected(set.resultSetId!)}>
                    <CodeXml className="size-4" />
                    {label ?? t('Edit')}
                    {options.length > 1 ? ' · ' + t('Result', { index: (set.setIndex ?? 0) + 1, count: set.rowCount ?? 0 }) : ''}
                </Button>
            ))}
            {chosen && (
                <EditDialog
                    chatId={context.chatId}
                    workId={workId}
                    sourceMessageId={sourceMessageId}
                    sourceArtifactId={'artifact_' + selected}
                    initial={chosen.sqlText!}
                    database={execution.session.database}
                    onClose={() => setSelected(null)}
                    onAttach={preview => {
                        context.attach(preview);
                        setSelected(null);
                    }}
                />
            )}
        </div>
    );
}

function EditDialog({
    chatId,
    workId,
    sourceMessageId,
    sourceArtifactId,
    initial,
    database,
    onClose,
    onAttach,
}: {
    chatId: string;
    workId: string;
    sourceMessageId?: string;
    sourceArtifactId: string;
    initial: string;
    database: string | null;
    onClose: () => void;
    onAttach: (preview: SqlHandoffPreview) => void;
}) {
    const t = useTranslations('SqlHandoff');
    const errorMessage = useHandoffError();
    const client = useQueryClient();
    const organizationId = useOrganizationId();
    const editorRef = useRef<editor.IStandaloneCodeEditor | null>(null);
    const [sql, setSql] = useState(initial);
    const [selected, setSelected] = useState<string[]>([]);
    const { member } = useCandidateAccess();
    const source = { workId, chatId, sourceMessageId, sourceArtifactId };
    const run = useMutation({
        gcTime: 0,
        mutationFn: (statement: string) =>
            executeActionClient<SqlHandoffRun>('work.runHandoffSql', { ...source, sql: statement, partialSelection: statement !== sql.trim() || undefined }, { organizationId }),
        onSuccess: result => {
            if (result.memorySuggestion?.candidateId) void refreshCandidates(client, organizationId, member?.userId);
            const [first] = result.results;
            setSelected(result.results.length === 1 && !first.limited && first.pointer.sql.trim() !== initial.trim() ? [first.pointer.resultSetId] : []);
        },
    });
    const prepare = useMutation({
        mutationFn: () => {
            const items = run.data?.results.filter(r => selected.includes(r.pointer.resultSetId)).map(r => ({ sourceArtifactId, result: r.pointer, executedSql: run.variables }));
            return executeActionClient<SqlHandoffPreview>(
                'work.prepareSqlHandoff',
                { source: 'work', chatId, workId, sourceMessageId: run.data?.sourceMessageId, items },
                { organizationId },
            );
        },
        onSuccess: preview => {
            client.setQueryData(['sql-handoff', organizationId, chatId, preview.handoffId], preview);
            onAttach(preview);
        },
    });
    const busy = run.isPending || prepare.isPending;
    function execute() {
        if (busy) return;
        const current = editorRef.current;
        const range = current?.getSelection();
        const selectedSql = range && !range.isEmpty() ? current?.getModel()?.getValueInRange(range) : null;
        const text = (selectedSql || sql).trim();
        if (!text) return;
        prepare.reset();
        setSelected([]);
        run.mutate(text);
    }
    return (
        <Dialog
            open
            onOpenChange={value => {
                if (!value && !busy) onClose();
            }}
        >
            <DialogContent className="max-h-[90dvh] overflow-auto sm:max-w-3xl">
                <DialogHeader>
                    <DialogTitle>{t('Edit')}</DialogTitle>
                    <DialogDescription>
                        {database ? database + ' · ' : ''}
                        {t('RunHint')}
                    </DialogDescription>
                </DialogHeader>
                <div className="h-56 overflow-hidden rounded-md border">
                    <MonacoEditor
                        language="sql"
                        value={sql}
                        onMount={instance => {
                            editorRef.current = instance;
                            instance.focus();
                        }}
                        onChange={value => {
                            if (value === sql) return;
                            setSql(value ?? '');
                            setSelected([]);
                            run.reset();
                            prepare.reset();
                        }}
                        options={{ automaticLayout: true, minimap: { enabled: false }, wordWrap: 'on', fontSize: 13, readOnly: busy, scrollBeyondLastLine: false }}
                    />
                </div>
                {run.data?.results.map(({ pointer, preview, limited }) => {
                    const changed = initial.trim() !== pointer.sql.trim();
                    return (
                        <section key={pointer.resultSetId} className="grid min-w-0 gap-2">
                            <label className="flex items-center gap-2 text-sm">
                                <Checkbox
                                    disabled={busy || limited || !changed}
                                    checked={selected.includes(pointer.resultSetId)}
                                    onCheckedChange={checked =>
                                        setSelected(ids => (checked === true ? [...ids, pointer.resultSetId] : ids.filter(id => id !== pointer.resultSetId)))
                                    }
                                />
                                {t('Result', { index: pointer.setIndex + 1, count: pointer.rowCount })}
                                {limited && <span className="text-destructive">{t('Limited')}</span>}
                                {!changed && <span className="text-muted-foreground">{t('Unchanged')}</span>}
                            </label>
                            {changed && <SqlRevision before={initial} after={pointer.sql} />}
                            {preview.length > 0 && (
                                <div className="max-h-40 overflow-auto rounded-md border">
                                    <table className="w-full whitespace-nowrap text-left text-xs">
                                        <caption className="p-1 text-muted-foreground">{t('Preview')}</caption>
                                        <thead>
                                            <tr>
                                                {Object.keys(preview[0]).map(key => (
                                                    <th className="p-2" key={key}>
                                                        {key}
                                                    </th>
                                                ))}
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {preview.map((row, i) => (
                                                <tr className="border-t" key={i}>
                                                    {Object.keys(preview[0]).map(key => (
                                                        <td key={key} className="max-w-64 truncate p-2">
                                                            {String(row[key] ?? 'NULL')}
                                                        </td>
                                                    ))}
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </div>
                            )}
                        </section>
                    );
                })}
                {run.data?.memorySuggestion && <SqlCandidate key={run.data.results[0].pointer.sessionId} suggestion={run.data.memorySuggestion} />}
                {(run.error || prepare.error) && (
                    <p className="text-sm text-destructive" role="alert">
                        {errorMessage(run.error || prepare.error)}
                    </p>
                )}
                <DialogFooter>
                    <Button type="button" disabled={busy} variant="ghost" onClick={onClose}>
                        {t('Cancel')}
                    </Button>
                    <Button type="button" disabled={busy || !sql.trim()} variant="outline" onClick={execute}>
                        <Play className="size-4" />
                        {run.isPending ? t('Running') : t('Run')}
                    </Button>
                    <Button type="button" disabled={busy || !selected.length || !run.data} onClick={() => prepare.mutate()}>
                        {prepare.isPending ? t('Checking') : t('Return')}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
