'use client';

import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Dialog, DialogContent, DialogTitle, DialogDescription, DialogFooter } from '@/registry/new-york-v4/ui/dialog';
import { knowledgeChoiceFetch, type KnowledgeChoice } from '@/lib/chat-context/knowledge-choice';

type Pending = { choices: KnowledgeChoice[]; finish: (id: string | null) => void };

// The transport belongs to a cached chat. Keep the active chooser on the
// workspace, and cancel a pending selection whenever its conversation changes.
export function useKnowledgeChoice(chatId: string, onChoose: (id: string) => void) {
    const t = useTranslations('WorkKnowledgeChoice');
    const [pending, setPending] = useState<Pending | null>(null);
    const active = useRef<Pending | null>(null);
    const current = useRef({ chatId, onChoose });
    useEffect(() => {
        current.current = { chatId, onChoose };
    }, [chatId, onChoose]);
    useEffect(() => () => active.current?.finish(null), [chatId]);
    const [transport] = useState(() =>
        knowledgeChoiceFetch(
            (url, init) => fetch(url, init),
            (id, choices, signal) =>
                new Promise(resolve => {
                    if (id !== current.current.chatId || signal?.aborted || active.current) return resolve(null);
                    const abort = () => finish(null);
                    const finish = (modelId: string | null) => {
                        signal?.removeEventListener('abort', abort);
                        if (active.current?.finish !== finish) return;
                        active.current = null;
                        setPending(null);
                        if (!modelId || current.current.chatId !== id || signal?.aborted) return resolve(null);
                        current.current.onChoose(modelId);
                        resolve(modelId);
                    };
                    active.current = { choices, finish };
                    signal?.addEventListener('abort', abort, { once: true });
                    setPending(active.current);
                }),
        ),
    );
    return {
        transport,
        dialog: pending && (
            <Dialog
                open
                onOpenChange={open => {
                    if (!open) pending.finish(null);
                }}
            >
                <DialogContent>
                    <DialogTitle>{t('Title')}</DialogTitle>
                    <DialogDescription>{t('Description')}</DialogDescription>
                    <div className="flex max-h-72 flex-col gap-2 overflow-y-auto">
                        {pending.choices.map(option => (
                            <Button
                                key={option.id}
                                type="button"
                                variant="outline"
                                className="h-auto justify-start whitespace-normal break-all text-start"
                                onClick={() => pending.finish(option.id)}
                            >
                                {option.name}
                            </Button>
                        ))}
                    </div>
                    <DialogFooter>
                        <Button variant="ghost" onClick={() => pending.finish(null)}>
                            {t('Cancel')}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        ),
    };
}
