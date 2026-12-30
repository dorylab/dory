'use client';

import { useRef, useState } from 'react';
import type { ReportTarget } from '@/lib/chat-context/report-target';
import { getChartResultFromPart } from '@/lib/agent-runs/chart-result';
import type { UIMessage } from 'ai';
import type { WorkDocumentSummary } from '@dory/shared/types/work-document';
import { useMutation, useQuery } from '@tanstack/react-query';
import { FilePlus2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';

import { useOrganizationId, useOrganizationPermissions } from '@/app/(app)/[organization]/components/organization-context';
import { executeActionClient } from '@/lib/actions/client';
import { workRequest } from '@/lib/work-documents/client';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Checkbox } from '@/registry/new-york-v4/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/registry/new-york-v4/ui/dialog';
import { SelectItem } from '@/registry/new-york-v4/ui/select';

import { ReportSelect } from './report-select';
import { flushReportDraft, notifyReportDraftChanged } from './report-draft-bridge';
import { useWorkReportStage } from './work-report-rollout';

export type AnswerTarget = { chatId: string; documentId?: string | null; projectId?: string | null; anchor?: ReportTarget };
export function AddAnswerToReport({ source, message, hasText, onOpen }: { source: AnswerTarget; message: UIMessage; hasText: boolean; onOpen: (id: string) => void }) {
    const organizationId = useOrganizationId();
    const permissions = useOrganizationPermissions();
    const enabled = useWorkReportStage('P1') && permissions?.report?.write && permissions.work?.read;
    const t = useTranslations('AddReportAnswer');
    const [open, setOpen] = useState(false);
    const operation = useRef('');
    const [selectedText, setSelectedText] = useState<string>();
    const [selected, select] = useState('');
    const [includeText, setIncludeText] = useState(hasText);
    const charts = permissions?.artifact?.read
        ? message.parts.flatMap(part => {
              if (!('toolCallId' in part) || (part.type !== 'tool-chartBuilder' && !(part.type === 'dynamic-tool' && part.toolName === 'chartBuilder'))) return [];
              const chart = getChartResultFromPart(part);
              return chart?.dataState === 'ready' && chart.source?.artifactId ? [part.toolCallId] : [];
          })
        : [];
    const [chartIds, setChartIds] = useState(charts);
    const reports = useQuery({
        enabled: Boolean(enabled && open),
        queryKey: ['work-documents', organizationId, 'answer-picker'],
        queryFn: ({ signal }) => workRequest<{ documents: WorkDocumentSummary[] }>('/api/work-documents', undefined, signal),
    });
    const choices =
        reports.data?.documents.filter(report => !report.archivedAt && report.status === 'ready' && (report.scope.projectId ?? null) === (source.projectId ?? null)) ?? [];
    const document = choices.find(report => report.id === (selected || source.documentId)) ?? choices.find(report => report.chatId === source.chatId);
    const add = useMutation({
        mutationFn: async () => {
            if (!document) throw new Error(t('Choose'));
            const draft = await flushReportDraft(document.id);
            const anchor = source.anchor?.id === document.id && source.anchor.visualId && source.anchor.revision === document.revision ? source.anchor : undefined;
            return executeActionClient<{ documentId: string; draftRevision: number }>(
                'report.workspace.addAnswer',
                {
                    operationId: operation.current,
                    selectedText: includeText ? selectedText : undefined,
                    anchorId: anchor ? (anchor.selection?.placementId ?? 'v_0_' + anchor.visualId) : undefined,
                    documentId: document.id,
                    revision: document.revision,
                    chatId: source.chatId,
                    messageId: message.id,
                    includeText,
                    chartIds,
                    workingDraft: draft?.id ? { id: draft.id, baseRevision: draft.baseRevision, revision: draft.revision } : undefined,
                },
                { organizationId },
            );
        },
        onSuccess: ({ documentId }) => {
            setOpen(false);
            if (source.documentId !== documentId) onOpen(documentId);
            notifyReportDraftChanged(documentId);
            toast.success(t('Added'));
        },
    });
    if (!enabled || (!hasText && !charts.length)) return null;
    return (
        <>
            <Button
                size="sm"
                type="button"
                variant="ghost"
                data-testid="work-add-answer"
                className="mt-1 h-7 gap-1.5 px-2 text-xs text-muted-foreground"
                onMouseDown={event => event.preventDefault()}
                onClick={event => {
                    const range = window.getSelection();
                    const row = event.currentTarget.closest('[data-work-message]');
                    const excerpt = range && !range.isCollapsed && row?.contains(range.anchorNode) && row.contains(range.focusNode) ? range.toString().trim() : '';
                    operation.current = crypto.randomUUID();
                    add.reset();
                    select('');
                    setSelectedText(excerpt || undefined);
                    setChartIds(excerpt ? [] : charts);
                    setIncludeText(hasText);
                    setOpen(true);
                }}
            >
                <FilePlus2 className="size-3.5" />
                {t('Add')}
            </Button>
            <Dialog
                open={open}
                onOpenChange={next => {
                    if (!add.isPending) setOpen(next);
                }}
            >
                <DialogContent>
                    <DialogHeader>
                        <DialogTitle>{t('Add')}</DialogTitle>
                        <DialogDescription>{t('Hint')}</DialogDescription>
                    </DialogHeader>
                    <ReportSelect value={document?.id ?? ''} onValueChange={select} aria-label={t('Choose')} disabled={!choices.length || add.isPending}>
                        <SelectItem value="__none" disabled>
                            {t('Choose')}
                        </SelectItem>
                        {choices.map(report => (
                            <SelectItem value={report.id} key={report.id}>
                                {report.title}
                            </SelectItem>
                        ))}
                    </ReportSelect>
                    {reports.isSuccess && !choices.length && <p className="text-sm text-muted-foreground">{t('Empty')}</p>}
                    {hasText && (
                        <label className="flex items-center gap-2 text-sm">
                            <Checkbox disabled={add.isPending} checked={includeText} onCheckedChange={checked => setIncludeText(checked === true)} />
                            {t('Text')}
                        </label>
                    )}
                    {selectedText && includeText && <blockquote className="line-clamp-4 border-l-2 pl-3 text-sm text-muted-foreground">{selectedText}</blockquote>}
                    {charts.map((id, index) => (
                        <label key={id} className="flex items-center gap-2 text-sm">
                            <Checkbox
                                disabled={add.isPending}
                                checked={chartIds.includes(id)}
                                onCheckedChange={checked => setChartIds(ids => (checked === true ? [...ids, id] : ids.filter(item => item !== id)))}
                            />
                            {t('Chart', { index: index + 1 })}
                        </label>
                    ))}
                    {(reports.error || add.error) && (
                        <p role="alert" className="text-sm text-destructive">
                            {(reports.error ?? add.error)?.message}
                        </p>
                    )}
                    <DialogFooter>
                        <Button type="button" variant="outline" onClick={() => setOpen(false)} disabled={add.isPending}>
                            {t('Cancel')}
                        </Button>
                        <Button
                            type="button"
                            data-testid="work-add-answer-confirm"
                            disabled={!document || (!includeText && !chartIds.length) || add.isPending}
                            onClick={() => add.mutate()}
                        >
                            {t('Apply')}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </>
    );
}
