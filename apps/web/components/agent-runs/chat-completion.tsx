'use client';

import { ChatReportButton } from '@/components/work-documents/chat-link';
import { useParams } from 'next/navigation';
import type { ChatCompletion } from '@dory/shared/types/chat-completion';
import type { WorkDocumentView } from '@dory/shared/types/work-document';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';

import { workRequest } from '@/lib/work-documents/client';
import { TraceCollapsible, TraceCollapsibleTrigger, TraceCollapsibleContent } from '@/registry/new-york-v4/ui/trace';
import { Button } from '@/registry/new-york-v4/ui/button';

export function ChatCompletionCard({
    completion,
    onContinue,
    onOpenReport,
    disabled,
}: {
    completion: ChatCompletion;
    onContinue?: () => void;
    onOpenReport?: (id: string, revision?: number) => void;
    disabled?: boolean;
}) {
    const t = useTranslations('AgentRuns.Chat.Completion');
    const { organization } = useParams<{ organization: string }>();
    const history = useTranslations('WorkDocuments.VersionHistory');
    const report = completion.report;
    const snapshot = useQuery({
        queryKey: ['work-document', organization, report?.documentId, report?.revision],
        enabled: Boolean(report?.documentId && report.revision && report.version === undefined),
        queryFn: () => workRequest<{ document: WorkDocumentView }>(`/api/work-documents/${encodeURIComponent(report!.documentId)}?revision=${report!.revision}`),
        staleTime: Infinity,
        retry: false,
    });
    if (completion.status === 'completed' && !completion.report && !completion.unfinished.length && !completion.canContinue) return null;

    const version = report?.version ?? snapshot.data?.document.version;
    return (
        <section className="my-3 space-y-2 rounded-lg border border-border bg-muted/20 p-3 text-sm" data-testid="chat-completion">
            <p role="status" aria-live="polite" className="font-medium">
                {t(completion.status)}
            </p>
            {completion.report && (
                <p className="text-muted-foreground">
                    {snapshot.error?.message === 'REPORT_VERSION_REMOVED'
                        ? history('Removed')
                        : completion.report.saved && !version
                          ? t('reportSavedWithoutVersion')
                          : t(completion.report.saved ? 'reportSaved' : completion.report.documentId ? 'reportPreserved' : 'reasons.REPORT_NOT_SAVED', {
                                revision: version ?? '',
                            })}
                </p>
            )}
            {completion.unfinished.length > 0 && (
                <TraceCollapsible>
                    <TraceCollapsibleTrigger>{t('details')}</TraceCollapsibleTrigger>
                    <TraceCollapsibleContent>
                        <ul className="mt-2 list-inside list-disc space-y-1">
                            {completion.unfinished.map(code => (
                                <li key={code}>{t(`reasons.${code}`)}</li>
                            ))}
                        </ul>
                    </TraceCollapsibleContent>
                </TraceCollapsible>
            )}
            <div className="flex flex-wrap gap-2">
                {completion.report?.documentId && onOpenReport && (
                    <Button
                        render={
                            <ChatReportButton
                                onOpen={onOpenReport}
                                report={{ id: completion.report.documentId, revision: completion.report.saved ? completion.report.revision : undefined }}
                            />
                        }
                        size="sm"
                        variant="outline"
                    >
                        {t('viewReport')}
                    </Button>
                )}
                {completion.canContinue && onContinue && (
                    <Button size="sm" variant="outline" disabled={disabled} onClick={onContinue}>
                        {t('continue')}
                    </Button>
                )}
            </div>
        </section>
    );
}
