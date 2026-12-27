'use client';

import { useWorkReportStage } from '@/components/work-documents/work-report-rollout';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { ArrowUp, Check, Pencil, X } from 'lucide-react';

import { readQueuedDrafts, saveQueuedDrafts, type QueuedDraft } from '@/lib/chat-context/work-queue';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Textarea } from '@/registry/new-york-v4/ui/textarea';
import { useQueueStorage } from './work-queue-storage';
import type { WorkTurnView } from '@dory/shared/types/work-turn';

type QueueOptions = {
    storageKey: string | null;
    organizationId: string;
    sessionId: string;
    saved: boolean;
    context: string;
    busy: boolean;
    blocked: boolean;
    waiting: boolean;
    needReview: boolean;
    readOnly: boolean;
    verify: () => Promise<boolean>;
    failed: boolean;
    turn?: WorkTurnView | null;
    steerable: boolean;
    steer: (id: string, text: string | null) => Promise<boolean>;
    submit: (item: QueuedDraft) => Promise<boolean>;
};

export function useWorkQueue({
    storageKey,
    organizationId,
    sessionId,
    saved,
    context,
    busy,
    blocked,
    waiting: pendingChecks,
    needReview,
    readOnly,
    verify,
    failed,
    turn,
    steerable,
    steer,
    submit,
}: QueueOptions) {
    const t = useTranslations('WorkConversationActions');
    const enabled = useWorkReportStage('P2');
    const [owner, setOwner] = useState<string | null>(null);
    const [queue, setQueue] = useState<QueuedDraft[]>([]);
    const [editing, setEditing] = useState<QueuedDraft | null>(null);
    const [paused, setPaused] = useState(true);
    const [interrupt, setInterrupt] = useState<string | null>(null);
    const [verifying, setVerifying] = useState(false);
    const [sending, setSending] = useState<string | null>(null);
    const [volatile, setVolatile] = useState(false);
    const [boundContext, setBoundContext] = useState(context);
    const inFlight = useRef<string | null>(null);
    const approved = useRef<string | null>(null);
    // A restored draft must be explicitly resumed. Never persist model credentials, files, or write grants.
    useEffect(() => {
        if (!storageKey) return;
        setOwner(storageKey);
        try {
            setQueue(readQueuedDrafts(window.sessionStorage, storageKey));
        } catch {
            setQueue([]);
        }
        approved.current = null;
        setPaused(true);
        setEditing(null);
        setInterrupt(null);
    }, [storageKey]);
    const active = Boolean(storageKey && owner === storageKey);
    useEffect(() => {
        if (storageKey && owner === storageKey) {
            try {
                setVolatile(!saveQueuedDrafts(window.sessionStorage, storageKey, queue));
            } catch {
                setVolatile(true);
            }
        }
    }, [storageKey, owner, queue]);
    const storage = useQueueStorage({ storageKey: active ? storageKey : null, organizationId, sessionId, saved, busy, queue, setQueue, setPaused });
    const waiting = pendingChecks || storage.pending;
    const changed = context !== boundContext;
    const first = queue[0];
    useEffect(() => {
        if (first && !busy && needReview) {
            approved.current = null;
            setPaused(true);
        }
    }, [first, busy, needReview]);
    const applied = first && turn?.steerApplied && turn.steerId === first.id;
    useEffect(() => {
        if (!applied || !first) return;
        setQueue(items => items.filter(item => item.id !== first.id));
        setInterrupt(null);
    }, [applied, first]);
    useEffect(() => {
        if (interrupt && !busy && !applied && turn?.status !== 'running') {
            setInterrupt(null);
            setPaused(true);
        }
    }, [interrupt, busy, applied, turn?.status]);
    useEffect(() => {
        if (!active || busy || !first || editing || inFlight.current || blocked || paused || verifying || interrupt || applied) return;
        if (changed || (failed && approved.current !== first.id)) {
            setPaused(true);
            return;
        }
        if (waiting) return;
        approved.current = null;
        inFlight.current = first.id;
        setSending(first.id);
        setInterrupt(null);
        void submit(first)
            .catch(() => false)
            .then(accepted => {
                if (accepted) setQueue(items => items.filter(item => item.id !== first.id));
                else setPaused(true);
                setSending(null);
                inFlight.current = null;
            });
    }, [active, busy, first, editing, blocked, paused, changed, failed, waiting, submit, verifying, interrupt, applied]);

    const [limit, setLimit] = useState(false);
    const enqueue = useCallback(
        (text: string) => {
            if (!active || !text.trim()) return false;
            if (queue.length >= 100 || text.trim().length > 64000) {
                setLimit(true);
                return false;
            }
            setLimit(false);
            setQueue(items => [...items, { id: crypto.randomUUID(), text: text.trim() }]);
            if (!queue.length) {
                setBoundContext(context);
                setPaused(false);
            }
            return true;
        },
        [active, context, queue.length],
    );

    const queuePanel =
        active && queue.length > 0 ? (
            <div className="mb-2 max-h-48 space-y-1 overflow-auto rounded-lg border bg-muted/30 p-2 text-xs" data-testid="work-queue">
                <div className="flex items-center gap-2 text-muted-foreground" role="status">
                    <span className="min-w-0 flex-1">
                        {t(changed ? 'Changed' : paused ? 'Paused' : waiting ? 'Waiting' : interrupt ? 'Redirecting' : 'Queued', { count: queue.length })}
                    </span>
                    {!busy && (paused || changed) && (
                        <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            className="h-6"
                            disabled={!!editing || !!sending || waiting || blocked}
                            onClick={() => {
                                approved.current = first.id;
                                setBoundContext(context);
                                setPaused(false);
                            }}
                        >
                            {t('Resume')}
                        </Button>
                    )}
                    {busy && !paused && !changed && (
                        <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            className="h-6"
                            disabled={!!editing || !!sending || blocked || !readOnly || waiting || verifying || !steerable || first.text.length > 12000}
                            title={t('RedirectHint')}
                            onClick={async () => {
                                setVerifying(true);
                                try {
                                    if ((interrupt || (await verify())) && (await steer(first.id, interrupt ? null : first.text))) setInterrupt(interrupt ? null : first.id);
                                    else setPaused(true);
                                } finally {
                                    setVerifying(false);
                                }
                            }}
                        >
                            <ArrowUp className="size-3" />
                            {t(interrupt ? 'UndoRedirect' : 'Redirect')}
                        </Button>
                    )}
                </div>
                {busy && (!readOnly || waiting || !steerable || first.text.length > 12000) && <p className="text-muted-foreground">{t('RedirectBlocked')}</p>}
                {storage.failed && (
                    <p role="alert" className="text-destructive">
                        {t('QueueSyncFailed')}
                    </p>
                )}
                {limit && (
                    <p role="alert" className="text-destructive">
                        {t('QueueLimit')}
                    </p>
                )}
                {volatile && (
                    <p role="alert" className="text-destructive">
                        {t('Volatile')}
                    </p>
                )}
                {queue.map(item => (
                    <div key={item.id} className="flex items-center gap-1">
                        {editing?.id === item.id ? (
                            <>
                                <Textarea
                                    autoFocus
                                    rows={2}
                                    className="min-h-12 flex-1 text-xs"
                                    aria-label={t('EditQueued')}
                                    value={editing.text}
                                    onChange={event => setEditing({ ...item, text: event.target.value })}
                                />
                                <Button
                                    size="icon"
                                    type="button"
                                    variant="ghost"
                                    className="size-6"
                                    disabled={!editing.text.trim() || editing.text.trim().length > 64000}
                                    aria-label={t('SaveQueued')}
                                    onClick={() => {
                                        setQueue(items => items.map(entry => (entry.id === item.id ? { ...entry, text: editing.text.trim() } : entry)));
                                        setEditing(null);
                                    }}
                                >
                                    <Check className="size-3.5" />
                                </Button>
                                <Button size="icon" type="button" variant="ghost" className="size-6" aria-label={t('DiscardEdit')} onClick={() => setEditing(null)}>
                                    <X className="size-3.5" />
                                </Button>
                            </>
                        ) : (
                            <>
                                <span title={item.text} className="min-w-0 flex-1 truncate">
                                    {item.text}
                                </span>
                                <Button
                                    size="icon"
                                    type="button"
                                    variant="ghost"
                                    className="size-6"
                                    disabled={!enabled || !!editing || item.id === sending || verifying || interrupt === item.id}
                                    aria-label={t('EditQueued')}
                                    onClick={() => setEditing(item)}
                                >
                                    <Pencil className="size-3.5" />
                                </Button>
                                <Button
                                    size="icon"
                                    type="button"
                                    variant="ghost"
                                    className="size-6"
                                    disabled={item.id === sending || verifying || interrupt === item.id}
                                    aria-label={t('CancelQueued')}
                                    onClick={() => {
                                        if (interrupt === item.id) setInterrupt(null);
                                        setQueue(items => items.filter(entry => entry.id !== item.id));
                                    }}
                                >
                                    <X className="size-3.5" />
                                </Button>
                            </>
                        )}
                    </div>
                ))}
            </div>
        ) : null;
    return {
        queuePanel,
        hasDrafts: active && queue.length > 0,
        enqueue: active ? enqueue : undefined,
        pause: () => {
            setPaused(true);
            setInterrupt(null);
        },
    };
}
