'use client';

import type { UIMessage } from 'ai';
import { getChatResumeRequest } from '@/lib/ai/chat-response-state';
import { getChatResponseText } from '@/lib/agent-runs/chat-response';
import { useCallback, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Dialog, DialogContent, DialogTitle, DialogDescription, DialogFooter } from '@/registry/new-york-v4/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/registry/new-york-v4/ui/select';
import { Button } from '@/registry/new-york-v4/ui/button';

export type RestartDatabase = { connectionId: string; database: string };
type Choice = RestartDatabase & { name: string };
type Request = { id: string; choices: Choice[] };

export function useResumeDatabase() {
    const [pending, setPending] = useState<Request | null>(null);
    const [selected, setSelected] = useState('');
    const t = useTranslations('WorkDocuments.RestartDatabase');
    const handle = useCallback((error: Error, id?: string) => {
        if (!id) return false;
        try {
            const result = JSON.parse(error.message);
            if (result.error !== 'CHAT_DATABASE_REQUIRED' || !Array.isArray(result.choices)) return false;
            const choices = result.choices.flatMap((source: { connectionId: string; databases: string[]; name: string }) =>
                source.databases.map(database => ({ connectionId: source.connectionId, name: source.name, database })),
            );
            setSelected('');
            setPending({ choices, id });
            return true;
        } catch {
            return false;
        }
    }, []);
    function dialog(messages: UIMessage[], restart: (id: string, choice: RestartDatabase, question: string) => void) {
        if (!pending) return null;
        const question = getChatResponseText(getChatResumeRequest(messages, pending.id)?.parts);
        return (
            <Dialog
                open
                onOpenChange={open => {
                    if (!open) setPending(null);
                }}
            >
                <DialogContent>
                    <DialogTitle>{t('Title')}</DialogTitle>
                    <DialogDescription>{t(pending.choices.length ? 'Description' : 'Empty')}</DialogDescription>
                    {pending.choices.length > 0 && (
                        <Select<string> value={selected || null} onValueChange={value => setSelected(value ?? '')}>
                            <SelectTrigger className="w-full" aria-label={t('Title')}>
                                <SelectValue placeholder={t('Title')} />
                            </SelectTrigger>
                            <SelectContent>
                                {pending.choices.map(({ name, database }, i) => (
                                    <SelectItem key={i} value={String(i)}>
                                        {name} / {database}
                                    </SelectItem>
                                ))}
                            </SelectContent>
                        </Select>
                    )}
                    <DialogFooter>
                        <Button variant="outline" onClick={() => setPending(null)}>
                            {t('Cancel')}
                        </Button>
                        <Button
                            disabled={!selected}
                            onClick={() => {
                                const choice = pending.choices[Number(selected)];
                                if (!choice || !selected) return;
                                setPending(null);
                                restart(pending.id, { connectionId: choice.connectionId, database: choice.database }, question);
                            }}
                        >
                            {t('Restart')}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        );
    }
    return { handle, dialog, pending: Boolean(pending) };
}
