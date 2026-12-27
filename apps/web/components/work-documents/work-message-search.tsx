'use client';

import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { ChevronDown, ChevronUp, Search, X } from 'lucide-react';
import type { UIMessage } from 'ai';

import { getChatResponseText } from '@/lib/agent-runs/chat-response';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Input } from '@/registry/new-york-v4/ui/input';

export function useWorkMessageSearch(chatId: string, messages: UIMessage[], showChat: () => void, focusId?: string | null) {
    const t = useTranslations('WorkConversationActions');
    const [search, setSearch] = useState<{ chatId: string; query: string; index: number } | null>(null);
    const trigger = useRef<HTMLButtonElement>(null);
    const selected = useRef<HTMLDivElement>(null);
    const open = search?.chatId === chatId;
    const query = open ? search.query.trim().toLocaleLowerCase() : '';
    // Only user-facing turns are searchable. Never inspect reasoning, tool arguments or raw evidence.
    const matches = query
        ? messages.filter(item => (item.role === 'user' || item.role === 'assistant') && getChatResponseText(item.parts).toLocaleLowerCase().includes(query))
        : [];
    const index = open && matches.length ? search.index % matches.length : 0;
    const match = open ? matches[index]?.id : (focusId ?? undefined);
    useEffect(() => {
        if (match) selected.current?.scrollIntoView({ block: 'center' });
    }, [match, query, messages.length]);
    const close = () => {
        setSearch(null);
        trigger.current?.focus();
    };
    const move = (offset: number) => {
        if (!open || !matches.length) return;
        setSearch({ ...search, index: (index + offset + matches.length) % matches.length });
    };
    return {
        match,
        selected,
        button: messages.length > 0 && (
            <Button
                type="button"
                variant="ghost"
                size="icon"
                className="size-8"
                aria-label={t('Search')}
                title={t('Search')}
                aria-expanded={open}
                ref={trigger}
                onClick={() => {
                    if (open) close();
                    else {
                        showChat();
                        setSearch({ chatId, query: '', index: 0 });
                    }
                }}
            >
                <Search className="size-4" />
            </Button>
        ),
        panel: open && (
            <div role="search" className="mx-auto flex w-full max-w-5xl shrink-0 items-center gap-1 px-4 pt-2" data-testid="work-message-search">
                <Input
                    type="search"
                    className="h-8 min-w-0 flex-1"
                    autoFocus
                    value={search.query}
                    aria-label={t('Search')}
                    placeholder={t('Search')}
                    onChange={event => setSearch({ chatId, query: event.target.value, index: 0 })}
                    onKeyDown={event => {
                        if (event.nativeEvent.isComposing) return;
                        if (event.key === 'Escape') close();
                        if (event.key === 'Enter') move(event.shiftKey ? -1 : 1);
                    }}
                />
                <span role="status" className="px-1 text-xs whitespace-nowrap text-muted-foreground tabular-nums">
                    {query && (matches.length ? index + 1 + ' / ' + matches.length : t('NoMatches'))}
                </span>
                <Button variant="ghost" size="icon" className="size-7 shrink-0" aria-label={t('PreviousMatch')} disabled={matches.length < 2} onClick={() => move(-1)}>
                    <ChevronUp className="size-4" />
                </Button>
                <Button variant="ghost" size="icon" className="size-7 shrink-0" aria-label={t('NextMatch')} disabled={matches.length < 2} onClick={() => move(1)}>
                    <ChevronDown className="size-4" />
                </Button>
                <Button variant="ghost" size="icon" className="size-7 shrink-0" aria-label={t('CloseSearch')} onClick={close}>
                    <X className="size-4" />
                </Button>
            </div>
        ),
    };
}
