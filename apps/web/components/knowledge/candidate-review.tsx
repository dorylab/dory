'use client';

import type { CandidateChoice, CandidateDecision } from '@dory/shared/types/knowledge-candidate';
import type { AnalysisScope } from '@dory/shared/types/work-document';
import { getAnalysisKnowledgeModelIds } from '@dory/shared/utils/analysis-scope';
import type { UIMessage } from 'ai';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Sparkles } from 'lucide-react';
import { useTranslations } from 'next-intl';

import { executeActionClient } from '@/lib/actions/client';
import type { ChatMetadata, ChatSubmission } from '@/lib/chat-context/types';
import { Button } from '@/registry/new-york-v4/ui/button';

import { useCandidateAccess } from './candidate-client';
import { privateOptions } from './memory-client';
import { CandidateCard } from './candidate-card';

export function useCandidateReview(message: UIMessage | undefined, scope: AnalysisScope, busy: boolean) {
    const { member, identity, organizationId, canRead } = useCandidateAccess();
    const metadata = message?.metadata as ChatMetadata | undefined;
    const workId = metadata?.agentRunId;
    const analysisId = metadata?.requestId;
    const marker = metadata?.candidateReview;
    const knowledgeModelId = marker?.knowledgeModelId ?? null;
    const enabled = Boolean(
        member && marker && workId && analysisId && message?.role === 'assistant' && !busy && scope.knowledgeMode !== 'none' && scope.connectionMode !== 'none',
    );
    const query = useQuery({
        ...privateOptions,
        enabled,
        queryKey: [...identity, 'reminder', workId, analysisId, knowledgeModelId, member?.sourceScope?.read],
        queryFn: ({ signal }) =>
            executeActionClient<CandidateDecision | null>('knowledge.getCandidateDecision', { workId, analysisId, knowledgeModelId }, { organizationId, signal }),
    });
    const candidate = query.isSuccess && query.data?.choice === 'pending' ? query.data.candidate : null;
    const stale =
        candidate &&
        (!canRead(candidate.connectionId) ||
            (candidate.connectionId && scope.connectionMode === 'manual' && !scope.connectionIds.includes(candidate.connectionId)) ||
            (scope.knowledgeMode === 'manual' && knowledgeModelId && !getAnalysisKnowledgeModelIds(scope).includes(knowledgeModelId)));
    const current = enabled && !stale ? candidate : null;
    const waiting = current ? current.impact !== 'hint' : marker?.waiting !== false;
    return {
        active: enabled && (waiting || !!current),
        candidate: current,
        pending: enabled && waiting,
        loading: query.isPending,
        retry: query.refetch,
    };
}

export function CandidateReview({
    review,
    responseId,
    disabled,
    submit,
}: {
    review: ReturnType<typeof useCandidateReview>;
    responseId: string;
    disabled: boolean;
    submit: (message: ChatSubmission) => Promise<boolean>;
}) {
    const t = useTranslations('Experience');
    const { candidate } = review;
    const decision = useMutation({
        ...privateOptions,
        mutationFn: async (choice: CandidateChoice) => {
            if (
                !candidate ||
                !(await submit({
                    text: t(choice),
                    files: [],
                    writeChoice: { mode: 'read' },
                    candidateChoice: { responseId, id: candidate.id, expectedRevision: candidate.revision, choice },
                }))
            )
                throw new Error('Review expired');
        },
    });
    if (!review.active || review.loading) return null;
    if (!candidate)
        return (
            <div role="status" className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
                {t('unavailable')}
                <Button size="sm" variant="ghost" onClick={() => void review.retry()}>
                    {t('retry')}
                </Button>
            </div>
        );
    if (candidate.impact === 'hint') return <CandidateCard candidate={candidate} />;
    return (
        <section className="my-2 space-y-3 rounded-lg border bg-card p-4 text-sm text-card-foreground" data-testid="candidate-review">
            <h3 className="flex items-center gap-2 font-medium">
                <Sparkles className="size-4 text-primary" />
                {t('before')}
            </h3>
            <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{candidate.text}</p>
            <p className="text-xs text-muted-foreground">{t(candidate.impact)}</p>
            <div className="flex flex-wrap gap-2">
                {(['use', 'skip', 'mute'] as const).map(option => (
                    <Button
                        key={option}
                        disabled={disabled || decision.isPending || decision.isSuccess}
                        size="sm"
                        variant={option === 'use' ? 'default' : option === 'skip' ? 'outline' : 'ghost'}
                        onClick={() => decision.mutate(option)}
                    >
                        {t(option)}
                    </Button>
                ))}
            </div>
            {decision.isError && (
                <p role="alert" className="text-xs text-destructive">
                    {t('unavailable')}
                </p>
            )}
        </section>
    );
}
