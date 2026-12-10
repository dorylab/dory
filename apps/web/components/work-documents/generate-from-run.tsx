'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useEffect } from 'react';
import type { RunReportStatus } from '@dory/shared/types/work-document';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';

import { Button } from '@/registry/new-york-v4/ui/button';
import { authFetch } from '@/lib/client/auth-fetch';
import { workRequest } from '@/lib/work-documents/client';
import { DelayedLoader } from '@/components/ui/delayed-loader';

export function GenerateWorkFromRun({ runId }: { runId: string }) {
    const t = useTranslations('WorkDocuments');
    const report = useTranslations('ReportUpdates');
    const { organization } = useParams<{ organization: string }>();
    const client = useQueryClient();
    const queryKey = ['run-report', organization, runId];
    const generation = useQuery({
        queryKey,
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
            <Button asChild variant="outline">
                <Link href={`/${organization}/reports/${documentId}`}>{report('ViewReport')}</Link>
            </Button>
        );
    const running = start.isPending || generation.data?.status === 'running';
    const error = start.error?.message ?? (generation.data?.status === 'failed' ? generation.data.error : generation.error?.message);
    return (
        <div className="grid justify-items-start gap-1">
            <Button variant="outline" aria-busy={running} disabled={running || generation.isPending} onClick={() => start.mutate()}>
                {running && <DelayedLoader variant="inline" aria-hidden />}
                {t('CreateWork')}
            </Button>
            {!running && error && (
                <span role="alert" className="max-w-xs text-xs text-destructive">
                    {error}
                </span>
            )}
        </div>
    );
}
