'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useEffect } from 'react';
import type { RunReportStatus } from '@dory/shared/types/work-document';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';

import { Button, buttonVariants } from '@/registry/new-york-v4/ui/button';
import { AiSetupNotice } from '@/components/ai-setup-notice';
import { useGuestAi } from '@/components/guest-ai';
import { aiErrorMessage, isAiSetupError } from '@/lib/ai/errors';
import { useAiAvailability } from '@/lib/client/ai-availability';
import { authFetch } from '@/lib/client/auth-fetch';
import { workRequest } from '@/lib/work-documents/client';
import { DelayedLoader } from '@/components/ui/delayed-loader';

export function GenerateWorkFromRun({ runId }: { runId: string }) {
    const t = useTranslations('WorkDocuments');
    const report = useTranslations('ReportUpdates');
    const { organization } = useParams<{ organization: string }>();
    const client = useQueryClient();
    const { confirm, needsSetup, canManage, consentRequired } = useAiAvailability('work');
    const { message } = useGuestAi();
    const queryKey = ['run-report', organization, runId];
    const generation = useQuery({
        queryKey,
        meta: { silentError: true },
        queryFn: ({ signal }) => workRequest<RunReportStatus>(`/api/work-documents?runId=${encodeURIComponent(runId)}`, undefined, signal),
        refetchOnMount: 'always',
        refetchOnWindowFocus: 'always',
        refetchInterval: query => (query.state.data?.status === 'running' ? 2000 : false),
    });
    const start = useMutation({
        mutationFn: async (): Promise<RunReportStatus> => {
            const response = await authFetch('/api/work-documents', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ runId }) });
            const result = await response.json();
            if (!response.ok) throw new Error(result.error ?? t('GenerateFailed'));
            return result;
        },
        onSuccess: async result => {
            await client.cancelQueries({ queryKey });
            client.setQueryData(queryKey, result);
        },
        onError: () => client.invalidateQueries({ queryKey }),
    });
    const documentId = generation.data?.status === 'ready' ? generation.data.documentId : null;
    useEffect(() => {
        if (documentId) {
            void client.invalidateQueries({ queryKey: ['work-documents', organization] });
            void client.invalidateQueries({ queryKey: ['work-document', organization, documentId] });
            void client.invalidateQueries({ queryKey: ['data-agent', organization] });
        }
    }, [client, documentId, organization]);
    if (documentId)
        return (
            <Link href={`/${organization}/reports/${documentId}`} className={buttonVariants({ variant: 'outline' })}>
                {report('ViewReport')}
            </Link>
        );
    const running = start.isPending || generation.data?.status === 'running';
    const error = start.error ?? (generation.data?.status === 'failed' ? generation.data.error : generation.error);
    return (
        <div className="grid min-w-0 max-w-xs justify-items-start gap-1">
            <Button
                variant="outline"
                aria-busy={running}
                disabled={running || generation.isPending}
                onClick={async () => {
                    if (await confirm()) start.mutate();
                }}
            >
                {running && <DelayedLoader variant="inline" aria-hidden />}
                {t('CreateWork')}
            </Button>
            {!running && (needsSetup || isAiSetupError(error)) ? (
                <AiSetupNotice canManage={canManage} consentRequired={consentRequired} />
            ) : (
                !running &&
                error && (
                    <span role="alert" className="text-xs text-destructive [overflow-wrap:anywhere]">
                        {message(aiErrorMessage(error)) || t('GenerateFailed')}
                    </span>
                )
            )}
        </div>
    );
}
