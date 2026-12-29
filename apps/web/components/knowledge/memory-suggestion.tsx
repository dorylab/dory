'use client';

import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { BookOpen } from 'lucide-react';
import { appendMemoryText, type MemoryDocument, type MemorySuggestion } from '@dory/shared/types/knowledge-memory';
import { executeActionClient } from '@/lib/actions/client';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/registry/new-york-v4/ui/dialog';
import { Textarea } from '@/registry/new-york-v4/ui/textarea';
import { SqlDiff } from '@/components/work-documents/sql-diff';
import { useMemoryClient } from './memory-client';

type Props = { suggestion: MemorySuggestion; source: 'sql' | 'chat' | 'proposal'; onClose?: () => void };

export function MemorySuggestionCard(props: Props) {
    const client = useMemoryClient(props.suggestion.connectionId);
    return client.enabled ? <Suggestion key={JSON.stringify([...client.key, props.suggestion.key])} {...props} client={client} /> : null;
}

function Suggestion({ suggestion, source, onClose, client }: Props & { client: ReturnType<typeof useMemoryClient> }) {
    const t = useTranslations('Memory');
    const { connectionId, key, revision } = suggestion;
    const [closed, close] = useState(false);
    const [before, review] = useState<MemoryDocument | null>();
    const [text, edit] = useState(suggestion.text);
    const after = appendMemoryText(before?.contentText ?? '', text);
    const finish = () => {
        close(true);
        onClose?.();
    };
    const save = useMutation({
        retry: false,
        gcTime: 0,
        networkMode: 'always',
        mutationFn: async (action: 'details' | 'remember' | 'confirm' | 'dismiss') => {
            if (action === 'dismiss') {
                if (source === 'sql') await executeActionClient('knowledge.dismissMemory', { connectionId, key }, client.options);
                return 'dismissed';
            }
            const current = await executeActionClient<MemoryDocument | null>('knowledge.readMemory', { connectionId }, client.options);
            const content = appendMemoryText(current?.contentText ?? '', text);
            if (
                action === 'details' ||
                (action === 'remember' && (current || revision !== null)) ||
                (action === 'confirm' && (current?.revision ?? null) !== (before?.revision ?? null))
            ) {
                review(current);
                return 'review';
            }
            if (!content) return 'duplicate';
            await client.save(content, current?.revision ?? null, 'suggestion');
            return 'saved';
        },
        onSuccess: status => {
            if (status === 'review') return;
            if (status === 'saved') {
                void client.refresh();
                toast.success(t('saved'));
            }
            if (status === 'duplicate') toast.info(t('duplicate'));
            finish();
        },
        onError: () => {
            review(undefined);
            toast.error(t('changed'));
        },
    });
    if (closed) return null;
    const busy = save.isPending;
    const sql = source === 'sql';
    return (
        <>
            {source === 'proposal' ? (
                <Button size="sm" variant="outline" disabled={busy} onClick={() => save.mutate('details')}>
                    {t('save')}
                </Button>
            ) : (
                <div data-testid="memory-suggestion" className="my-1 flex flex-wrap items-center gap-1 rounded-md bg-muted/50 px-2 py-1 text-sm text-foreground">
                    <BookOpen className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                    <span className="mr-auto min-w-0 break-words" role="status">
                        {t(sql ? 'sqlPrompt' : 'chatPrompt', { text: suggestion.text })}
                    </span>
                    <Button variant="secondary" size="sm" disabled={busy} onClick={() => save.mutate('remember')}>
                        {t('remember')}
                    </Button>
                    <Button variant="ghost" size="sm" disabled={busy} onClick={() => save.mutate('details')}>
                        {t(sql ? 'details' : 'edit')}
                    </Button>
                    <Button variant="ghost" size="sm" disabled={busy} onClick={() => save.mutate('dismiss')}>
                        {t(sql ? 'ignore' : 'once')}
                    </Button>
                </div>
            )}
            {before !== undefined && (
                <Dialog
                    open
                    onOpenChange={open => {
                        if (!open && !busy) {
                            review(undefined);
                            edit(suggestion.text);
                        }
                    }}
                >
                    <DialogContent className="max-h-[85dvh] overflow-auto">
                        <DialogHeader>
                            <DialogTitle>{t('save')}</DialogTitle>
                            <DialogDescription>{t('private')}</DialogDescription>
                        </DialogHeader>
                        <Textarea aria-label={t('edit')} value={text} disabled={busy} onChange={event => edit(event.target.value)} />
                        {after ? <SqlDiff before={before?.contentText ?? ''} after={after} /> : text.trim() && <p role="status">{t('duplicate')}</p>}
                        <Button disabled={busy || !after} onClick={() => save.mutate('confirm')}>
                            {t('save')}
                        </Button>
                    </DialogContent>
                </Dialog>
            )}
        </>
    );
}
