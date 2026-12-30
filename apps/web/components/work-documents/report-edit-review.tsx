'use client';

import { flushReportDraft, notifyReportDraftChanged } from './report-draft-bridge';
import { useWorkReportStage } from '@/components/work-documents/work-report-rollout';
import { SmartCodeBlock } from '@/components/@dory/ui/code-block/code-block';
import { useState } from 'react';
import { useParams } from 'next/navigation';
import { Checkbox } from '@/registry/new-york-v4/ui/checkbox';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/registry/new-york-v4/ui/dialog';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useFormatter, useTranslations } from 'next-intl';

import type { PendingReportEdit, ReportEditReviewItem } from '@/lib/server/report-edit-review';
import { workRequest } from '@/lib/work-documents/client';
import { useOrganizationPermissions } from '@/app/(app)/[organization]/components/organization-context';

type Props = { documentId: string; busy?: boolean; requestId?: string; onApplied?: (revision: number) => void };

function ChangePreview({
    edit,
    side,
    reviewed,
    onReview,
}: {
    edit: PendingReportEdit;
    side: 'before' | 'after';
    reviewed?: string[];
    onReview?: (id: string, checked: boolean) => void;
}) {
    const t = useTranslations('ReportEditReview');
    const layouts = useTranslations('ReportLayouts');
    const snapshot = edit[side];
    const other = edit[side === 'before' ? 'after' : 'before'];
    const changed = snapshot.visuals.filter(visual => JSON.stringify(visual) !== JSON.stringify(other.visuals.find(item => item.id === visual.id)));
    return (
        <section className="min-w-0 space-y-3 rounded-lg border p-3 text-sm">
            <h3 className="text-muted-foreground font-medium">
                {t(side)} {side === 'before' ? 'v' + edit.version : edit.stale ? null : 'v' + (edit.version + 1)}
            </h3>
            <p className="font-medium break-words">{snapshot.title}</p>
            {snapshot.body !== other.body && <SmartCodeBlock type="markdown" value={snapshot.body} maxHeightClassName="max-h-48" />}
            {JSON.stringify(snapshot.filters) !== JSON.stringify(other.filters) && (
                <div className="space-y-1 text-xs">
                    <p>{t('filters')}</p>
                    <SmartCodeBlock type="json" value={JSON.stringify(snapshot.filters, null, 2)} maxHeightClassName="max-h-48" />
                </div>
            )}
            {changed.map(visual => (
                <div key={visual.id} className="space-y-1">
                    <p className="font-medium break-words">{visual.title}</p>
                    <p className="text-muted-foreground break-all text-xs">
                        {visual.id} · {visual.evidenceId}
                    </p>
                    {visual.placements?.length > 0 && (
                        <ul data-testid="report-review-layouts" className="space-y-1 break-words text-xs text-muted-foreground">
                            {visual.placements.map((impact, index) => (
                                <li key={index}>
                                    {[layouts(impact.layout), impact.page, impact.visualId !== visual.id ? impact.title : null, impact.hidden ? layouts('hidden') : null]
                                        .filter(Boolean)
                                        .join(' · ')}
                                    {(impact.binding || impact.scenario) && (
                                        <SmartCodeBlock
                                            type="json"
                                            value={JSON.stringify({ binding: impact.binding, scenario: impact.scenario }, null, 2)}
                                            maxHeightClassName="max-h-48"
                                        />
                                    )}
                                </li>
                            ))}
                        </ul>
                    )}
                    <SmartCodeBlock type="json" value={JSON.stringify(visual.chart ?? visual.chartSpec ?? visual.metric ?? visual.type, null, 2)} maxHeightClassName="max-h-48" />
                    {visual.simulation && <SmartCodeBlock type="json" value={JSON.stringify(visual.simulation, null, 2)} maxHeightClassName="max-h-48" />}
                    {visual.values.map((cell, index) => (
                        <p key={index} className="text-xs break-words">
                            {cell.display && <strong className="mr-2 tabular-nums">{cell.display}</strong>}
                            {cell.column} [{cell.rowIndex}] = {JSON.stringify(cell.value)}
                        </p>
                    ))}
                </div>
            ))}
            {snapshot.sources.map(source => (
                <div className="space-y-1" key={source.artifactId}>
                    <p className="break-words">{[source.connectionName, source.sourceDatabaseName, source.sourceSchemaName, source.title].filter(Boolean).join(' · ')}</p>
                    <p className="text-muted-foreground text-xs break-all">
                        {source.artifactId} · {source.capturedAt}
                    </p>
                    {source.sql && <SmartCodeBlock type="sql" value={source.sql} maxHeightClassName="max-h-48" />}
                    {!!source.rows.length && (
                        <>
                            <p className="text-muted-foreground text-xs">{t('raw', { count: source.rowCount ?? source.rows.length })}</p>
                            <SmartCodeBlock type="json" value={JSON.stringify(source.rows, null, 2)} maxHeightClassName="max-h-48" />
                        </>
                    )}
                </div>
            ))}
            {edit.reasons.includes('evidence') &&
                snapshot.knowledge.map(item => (
                    <div key={item.ref}>
                        <p className="font-medium break-words">
                            {item.title} · {item.revision}
                        </p>
                        <p className="whitespace-pre-wrap break-words">{item.content}</p>
                    </div>
                ))}
            {snapshot.groups.map(group => (
                <div key={group.id} className="break-words">
                    <span className="text-muted-foreground">{group.id}</span>
                    <p>{group.text}</p>
                    {group.references.map(reference => (
                        <p key={reference.artifactId}>
                            {snapshot.sources.find(item => item.artifactId === reference.artifactId)?.title} {reference.explanation}
                        </p>
                    ))}
                    {group.needsReview && side === 'after' && (
                        <label className="mt-2 flex items-center gap-2 text-sm">
                            <Checkbox
                                data-testid="report-review-group"
                                disabled={edit.stale}
                                checked={!!reviewed?.includes(group.id)}
                                onCheckedChange={checked => onReview?.(group.id, checked === true)}
                            />
                            {t('group', { id: group.id })}
                        </label>
                    )}
                </div>
            ))}
        </section>
    );
}

export function ReportEditReview({ documentId, busy, requestId, onApplied }: Props) {
    const t = useTranslations('ReportEditReview');
    const draftT = useTranslations('AddReportAnswer');
    const format = useFormatter();
    const { organization } = useParams<{ organization: string }>();
    const permissions = useOrganizationPermissions();
    const reportEditing = useWorkReportStage('P1');
    const client = useQueryClient();
    const [open, setOpen] = useState<string | null>(null);
    const [reviewed, setReviewed] = useState<string[]>([]);
    const path = `/api/work-documents/${encodeURIComponent(documentId)}/reviews`;
    const key = ['report-edit-review', organization, documentId];
    const enabled = !busy && Boolean(documentId && permissions?.report?.write);
    const query = useQuery({
        queryKey: [...key, requestId],
        enabled,
        queryFn: ({ signal }) => workRequest<{ edits: ReportEditReviewItem[] }>(requestId ? `${path}?requestId=${encodeURIComponent(requestId)}` : path, undefined, signal),
        retry: false,
    });
    const mutation = useMutation({
        mutationFn: async (body: { action: 'approve' | 'discard'; requestId: string; token: string; reviewedEvidenceGroupIds?: string[] }) => {
            if (body.action === 'approve') await flushReportDraft(documentId);
            return workRequest<{ revision: number | null; draftRevision?: number }>(path, body);
        },
        onSuccess: async ({ revision, draftRevision }) => {
            if (draftRevision) notifyReportDraftChanged(documentId);
            setOpen(null);
            if (revision !== null) {
                onApplied?.(revision);
                if (typeof BroadcastChannel !== 'undefined') {
                    const channel = new BroadcastChannel(`report:${organization}:${documentId}`);
                    channel.postMessage(revision);
                    channel.close();
                }
                await Promise.all([
                    client.invalidateQueries({ queryKey: ['work-document', organization, documentId] }),
                    client.invalidateQueries({ queryKey: ['work-documents', organization] }),
                    client.invalidateQueries({ queryKey: ['data-agent', organization] }),
                ]);
            }
        },
        onSettled: () => client.invalidateQueries({ queryKey: key }),
    });
    if (!enabled) return null;
    if (query.isError)
        return (
            <Button size="sm" variant="ghost" onClick={() => void query.refetch()}>
                {t('retry')}
            </Button>
        );
    if (!query.data?.edits.length) return null;

    return (
        <div className="shrink-0" data-testid="report-edit-review">
            {query.data.edits.map(edit => {
                const unavailable = 'unavailable' in edit;
                const missingReview = !unavailable && edit.after.groups.some(group => group.needsReview && !reviewed.includes(group.id));
                const decide = (action: 'approve' | 'discard') =>
                    mutation.mutate({ action, requestId: edit.requestId, token: edit.token, reviewedEvidenceGroupIds: action === 'approve' ? reviewed : undefined });
                return (
                    <div key={edit.token} className="bg-muted/50 flex flex-wrap items-center justify-between gap-2 border-b px-3 py-2 text-sm">
                        <span className="min-w-0 flex-1 truncate">
                            {unavailable
                                ? t('unavailable', { date: format.dateTime(new Date(edit.submittedAt), { dateStyle: 'short', timeStyle: 'short' }) })
                                : t('pending', { title: edit.after.title })}
                        </span>
                        <Button
                            variant="outline"
                            size="sm"
                            data-testid={unavailable ? 'report-review-unavailable' : 'report-review-open'}
                            onClick={() => {
                                mutation.reset();
                                setReviewed([]);
                                setOpen(edit.token);
                            }}
                        >
                            {unavailable ? t('discard') : t('open')}
                        </Button>
                        <Dialog
                            open={open === edit.token}
                            onOpenChange={next => {
                                if (!next && !mutation.isPending) setOpen(null);
                            }}
                        >
                            <DialogContent className="flex max-h-[85dvh] flex-col sm:max-w-4xl">
                                <DialogHeader>
                                    <DialogTitle>{unavailable ? t('discard') : t('open')}</DialogTitle>
                                    <DialogDescription>
                                        {unavailable ? t('discardUnavailable') : edit.stale ? t('conflict') : edit.workingProposal ? draftT('Hint') : t('description')}
                                    </DialogDescription>
                                </DialogHeader>
                                {!unavailable && (
                                    <>
                                        <div className="flex flex-wrap gap-2">
                                            {edit.reasons.map(reason => (
                                                <span className="bg-muted rounded-md px-2 py-1 text-xs" key={reason}>
                                                    {t(reason)}
                                                </span>
                                            ))}
                                        </div>
                                        <div className="grid min-h-0 gap-3 overflow-y-auto sm:grid-cols-2">
                                            <ChangePreview edit={edit} side="before" />
                                            <ChangePreview
                                                edit={edit}
                                                side="after"
                                                reviewed={reviewed}
                                                onReview={(id, checked) => setReviewed(previous => (checked ? [...previous, id] : previous.filter(item => item !== id)))}
                                            />
                                        </div>
                                    </>
                                )}
                                {mutation.error && (
                                    <p role="alert" className="text-destructive text-sm">
                                        {mutation.error.message}
                                    </p>
                                )}
                                <DialogFooter>
                                    <Button variant="outline" disabled={mutation.isPending} onClick={() => setOpen(null)}>
                                        {t('later')}
                                    </Button>
                                    <Button variant="ghost" data-testid="report-review-discard" disabled={mutation.isPending} onClick={() => decide('discard')}>
                                        {t('discard')}
                                    </Button>
                                    {!unavailable && (
                                        <Button
                                            data-testid="report-review-confirm"
                                            disabled={!reportEditing || mutation.isPending || edit.stale || missingReview}
                                            onClick={() => decide('approve')}
                                        >
                                            {edit.workingProposal ? t('applyDraft') : t('approve')}
                                        </Button>
                                    )}
                                </DialogFooter>
                            </DialogContent>
                        </Dialog>
                    </div>
                );
            })}
        </div>
    );
}
