'use client';

import { useState } from 'react';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/registry/new-york-v4/ui/dialog';
import type { ChartOverride, ChartPresentation, ChartResultPart } from '@dory/shared/types/chat-chart';
import { effectiveChart, getChartOverride } from '@dory/shared/utils/chat-chart';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';

import { executeActionClient } from '@/lib/actions/client';
import { useOrganizationId, useOrganizationPermissions } from '@/app/(app)/[organization]/components/organization-context';

import { ChartResultCard } from './index';

export function ChatChart({
    result,
    metadata,
    toolCallId,
    messageId,
    sessionId,
    editable,
    onUpdated,
}: {
    result: ChartResultPart;
    metadata: unknown;
    toolCallId: string;
    messageId: string;
    sessionId?: string | null;
    editable: boolean;
    onUpdated?: (toolCallId: string, entry: ChartOverride) => void;
}) {
    const t = useTranslations('DoryUI.ChartResult');
    const [pending, setPending] = useState<{ preview: ChartResultPart; confirm: string } | null>(null);
    const organizationId = useOrganizationId();
    const permissions = useOrganizationPermissions();
    const canRefresh = permissions?.work?.write && permissions.artifact?.read && permissions.connection.read && permissions.data.read;
    const queryClient = useQueryClient();
    const [saved, setSaved] = useState<ChartOverride | null>(null);
    const original = getChartOverride(metadata, toolCallId);
    const current = saved && saved.version > original.version ? saved : original;
    const resolved = effectiveChart(result, { chartOverrides: { [toolCallId]: current } }, toolCallId);
    const onSuccess = (entry: ChartOverride) => {
        setSaved(entry);
        onUpdated?.(toolCallId, entry);
        void queryClient.invalidateQueries({ predicate: query => query.queryKey.some(key => key === sessionId || key === 'agent-works' || key === 'data-agent') });
    };
    const target = { sessionId, messageId, toolCallId, expectedVersion: current.version };
    const mutation = useMutation({
        mutationFn: (presentation: ChartPresentation | null) => executeActionClient<ChartOverride>('chat.chart.update', { ...target, presentation }, { organizationId }),
        onSuccess: entry => onSuccess({ ...entry, ...(current.snapshot ? { snapshot: current.snapshot } : {}) }),
    });
    const refresh = useMutation({
        mutationFn: (confirm?: string) =>
            executeActionClient<{ entry: ChartOverride } | { preview: ChartResultPart; confirm: string }>(
                'chat.chart.refresh',
                { ...target, artifactId: resolved.source?.artifactId, confirm },
                { organizationId },
            ),
        onSuccess: response => {
            if ('entry' in response) {
                onSuccess(response.entry);
                setPending(null);
            } else setPending(response);
        },
    });
    return (
        <>
            <ChartResultCard
                result={resolved}
                organizationId={organizationId}
                onRefresh={
                    canRefresh && editable && sessionId && resolved.source?.artifactId && resolved.source.pluginSource?.replayable ? () => refresh.mutate(undefined) : undefined
                }
                refreshing={refresh.isPending || mutation.isPending}
                onSave={
                    editable && sessionId
                        ? async presentation => {
                              await mutation.mutateAsync(presentation);
                          }
                        : undefined
                }
            />
            {refresh.isError && !pending && (
                <p role="alert" className="text-sm text-destructive">
                    {t('RefreshFailed')}
                </p>
            )}
            {pending && (
                <Dialog
                    open
                    onOpenChange={open => {
                        if (!open && !refresh.isPending) {
                            setPending(null);
                            refresh.reset();
                        }
                    }}
                >
                    <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-3xl">
                        <DialogHeader>
                            <DialogTitle>{t('Refresh')}</DialogTitle>
                            <DialogDescription>{t('RefreshPreview')}</DialogDescription>
                        </DialogHeader>
                        <ChartResultCard result={pending.preview} interactive={false} />
                        {refresh.isError && (
                            <p role="alert" className="text-sm text-destructive">
                                {t('RefreshFailed')}
                            </p>
                        )}
                        <DialogFooter>
                            <Button
                                variant="outline"
                                disabled={refresh.isPending}
                                onClick={() => {
                                    setPending(null);
                                    refresh.reset();
                                }}
                            >
                                {t('Cancel')}
                            </Button>
                            <Button disabled={refresh.isPending} onClick={() => refresh.mutate(pending.confirm)}>
                                {t(refresh.isPending ? 'Saving' : 'Save')}
                            </Button>
                        </DialogFooter>
                    </DialogContent>
                </Dialog>
            )}
        </>
    );
}
