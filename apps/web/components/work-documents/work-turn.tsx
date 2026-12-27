'use client';

import { useCallback, useEffect, useRef } from 'react';
import type { UIMessage } from 'ai';
import type { WorkTurnView } from '@dory/shared/types/work-turn';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';

import { apiFetchSessionDetail } from '@/app/(app)/[organization]/[connectionId]/chatbot/core/api';
import { Button } from '@/registry/new-york-v4/ui/button';

type TurnAction = { action: 'status'; messageId?: string } | { action: 'steer'; requestId: string; id: string; text: string | null } | { action: 'acknowledge'; requestId: string };

export function useWorkTurn(organizationId: string, sessionId: string, busy: boolean, messages: UIMessage[], setMessages: (next: UIMessage[]) => void) {
    const t = useTranslations('WorkConversationActions');
    const client = useQueryClient();
    const key = ['work-turn', organizationId, sessionId];
    const request = useCallback(
        async (action: TurnAction) => {
            const response = await fetch('/api/chat/turns', {
                method: 'POST',
                headers: { 'content-type': 'application/json', 'x-dory-organization-id': organizationId },
                body: JSON.stringify({ ...action, sessionId }),
                cache: 'no-store',
            });
            if (!response.ok) throw new Error('Work turn unavailable');
            const data = (await response.json()) as { turn: WorkTurnView | null };
            return data.turn;
        },
        [sessionId, organizationId],
    );
    const query = useQuery({
        queryKey: key,
        queryFn: () => request({ action: 'status' }),
        refetchInterval: q => (busy || q.state.data?.status === 'running' ? 900 : q.state.data?.approval ? 3000 : false),
        retry: 1,
        refetchOnReconnect: 'always',
        staleTime: 0,
        gcTime: 0,
    });
    const change = useMutation({ mutationFn: request, retry: false, onSuccess: turn => client.setQueryData(key, turn), onSettled: () => query.refetch() });
    const refreshed = useRef<string | null>(null);
    const refetch = query.refetch;
    useEffect(() => {
        void refetch();
    }, [refetch, busy]);
    const turn = query.data;
    const external = Boolean(!busy && turn?.status === 'running');
    const unknown = turn?.status === 'unknown';
    const recovering = useRef(false);
    const result = turn?.responseId;
    useEffect(() => {
        if (busy) return;
        if (external) recovering.current = true;
        if (!result || refreshed.current === result || (!recovering.current && messages.some(item => item.id === result))) return;
        if (external) return;
        let cancelled = false;
        // Retry the read only. A dropped response must never turn into a second model request.
        void client
            .fetchQuery({
                queryKey: ['work-turn-result', organizationId, sessionId, result],
                queryFn: ({ signal }) => apiFetchSessionDetail(sessionId, { signal }),
                gcTime: 0,
                retry: 1,
                meta: { silentError: true },
            })
            .then(detail => {
                if (cancelled || !detail.messages.some(item => item.id === result)) return;
                refreshed.current = result;
                recovering.current = false;
                setMessages(detail.messages);
            })
            .catch(() => {});
        return () => {
            cancelled = true;
        };
    }, [external, result, busy, client, organizationId, sessionId, messages, setMessages, query.dataUpdatedAt]);
    const prior = messages.findLast(item => item.role === 'user');
    const steerable = !!turn?.steerable && turn.messageId === prior?.id;
    const banner =
        unknown || external || turn?.approval ? (
            <div role="status" className="mb-2 flex items-center gap-2 rounded-md border bg-muted/30 p-2 text-xs">
                <span className="min-w-0 flex-1">{t(unknown ? 'TurnUnknown' : external ? 'TurnRunning' : 'TurnApproval')}</span>
                {unknown && !turn.approval && (
                    <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={change.isPending}
                        onClick={() => change.mutate({ action: 'acknowledge', requestId: turn.requestId })}
                    >
                        {t('Acknowledge')}
                    </Button>
                )}
            </div>
        ) : null;
    return {
        turn,
        banner,
        external: external || unknown,
        steerable,
        steer: async (id: string, text: string | null) => {
            if (!turn || !steerable) return false;
            try {
                const next = await change.mutateAsync({ action: 'steer', requestId: turn.requestId, id, text });
                return !!next && (text ? next.steerId === id : !next.steerId);
            } catch {
                return false;
            }
        },
        inspect: async (messageId: string) => {
            const existing = await request({ action: 'status', messageId });
            if (existing && (existing.messageId === messageId || existing.steerApplied)) return 'accepted';
            const latest = await request({ action: 'status' });
            if (latest?.approval || latest?.status === 'unknown' || latest?.status === 'running') return 'wait';
            return 'open';
        },
    };
}
