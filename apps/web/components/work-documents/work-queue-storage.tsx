'use client';

import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { WorkQueueSnapshot } from '@dory/shared/types/work-turn';

import { mergeQueue, restoreQueue, sameQueue, type QueuedDraft } from '@/lib/chat-context/work-queue';

function receipt(key: string, drafts?: QueuedDraft[]) {
    try {
        const storage = window.sessionStorage;
        const entry = key + ':acknowledged';
        if (drafts === undefined) return JSON.parse(storage.getItem(entry) ?? '[]') as unknown;
        if (drafts.length) storage.setItem(entry, JSON.stringify(drafts.map(item => item.id)));
        else storage.removeItem(entry);
    } catch {
        // The server is authoritative, including when this browser blocks session storage.
    }
}

export function useQueueStorage({
    storageKey,
    organizationId,
    sessionId,
    saved,
    busy,
    queue,
    setQueue,
    setPaused,
}: {
    storageKey: string | null;
    organizationId: string;
    sessionId: string;
    saved: boolean;
    busy: boolean;
    queue: QueuedDraft[];
    setQueue: Dispatch<SetStateAction<QueuedDraft[]>>;
    setPaused: Dispatch<SetStateAction<boolean>>;
}) {
    const client = useQueryClient();
    const key = ['work-turn-queue', storageKey];
    const [base, setBase] = useState<{ owner: string | null; snapshot: WorkQueueSnapshot } | null>(null);
    const previous = base?.owner === storageKey ? base.snapshot : null;
    const enabled = Boolean(storageKey && (saved || queue.length || previous));
    async function request(save?: WorkQueueSnapshot): Promise<WorkQueueSnapshot> {
        const body = JSON.stringify({ sessionId, save });
        const response = await fetch('/api/chat/turns/queue', {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-dory-organization-id': organizationId },
            body,
            cache: 'no-store',
            keepalive: Boolean(save && new Blob([body]).size < 48000),
        });
        if (!response.ok) throw new Error('Queue unavailable: ' + response.status);
        return await response.json();
    }
    const query = useQuery({
        queryKey: key,
        enabled,
        queryFn: () => request(),
        staleTime: 0,
        gcTime: 0,
        retry: false,
        meta: { silentError: true },
        refetchInterval: q => (q.state.error ? (queue.length ? 2500 : false) : busy || queue.length ? 3500 : 15000),
    });
    const inFlight = useRef(false);
    const failed = useRef<number | null>(null);
    const { mutate, isPending, isError } = useMutation({
        mutationFn: request,
        retry: false,
        meta: { silentError: true },
        onSuccess: (next, sent) => {
            if (!storageKey) return;
            failed.current = null;
            receipt(storageKey, next.drafts);
            client.setQueryData(key, next);
            setBase({ owner: storageKey, snapshot: next });
            if (sent && !sameQueue(next.drafts, sent.drafts)) {
                setQueue(items => mergeQueue(sent.drafts, items, next.drafts));
                setPaused(true);
            }
        },
        onError: () => {
            failed.current = query.dataUpdatedAt;
            setPaused(true);
            // Retry after the next poll. A rejected write must never create a tight retry loop.
        },
        onSettled: () => {
            inFlight.current = false;
        },
    });
    const current = query.data;
    const synced = !!previous && previous.revision === current?.revision && sameQueue(previous.drafts, queue);
    useEffect(() => {
        if (!enabled || inFlight.current || isPending || !current || query.isError || !storageKey) return;
        if (!previous || previous.revision !== current.revision) {
            if (previous && previous.revision > current.revision) {
                client.setQueryData(['work-turn-queue', storageKey], previous);
                return;
            }
            const merged = previous ? mergeQueue(previous.drafts, queue, current.drafts) : restoreQueue(queue, current.drafts, receipt(storageKey));
            receipt(storageKey, current.drafts);
            if (!sameQueue(merged, queue)) {
                setQueue(merged);
                setPaused(true);
            }
            setBase({ owner: storageKey, snapshot: current });
            return;
        }
        if (synced || failed.current === query.dataUpdatedAt) return;
        inFlight.current = true;
        mutate({ revision: previous.revision, drafts: queue });
    }, [enabled, current, previous, query.dataUpdatedAt, query.isError, isPending, storageKey, queue, synced, mutate, setPaused, setQueue, client]);
    return { pending: enabled && (!synced || isPending || query.isError), failed: enabled && (query.isError || (isError && !synced)) };
}
