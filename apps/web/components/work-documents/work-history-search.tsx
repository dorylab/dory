'use client';

import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import type { AgentWorkSummary } from '@dory/shared/types/agent-work';
import type { WorkHistoryMatch } from '@dory/shared/types/work-turn';
import { Database, MessageSquareText, SquareTerminal } from 'lucide-react';

import { useCurrentOrganizationAccess, useOrganizationId } from '@/app/(app)/[organization]/components/organization-context';
import { workRequest } from '@/lib/work-documents/client';
import { Button } from '@/registry/new-york-v4/ui/button';

export function useWorkHistorySearch(query: string, projectId: string | undefined, recents: { hasMore: boolean; searchKey: string[] }) {
    const organizationId = useOrganizationId();
    const viewer = useCurrentOrganizationAccess();
    const normalized = query.trim();
    const [term, setTerm] = useState('');
    useEffect(() => {
        const timer = setTimeout(() => setTerm(normalized), 250);
        return () => clearTimeout(timer);
    }, [normalized]);
    const permissions = viewer.data?.permissions;
    const canSearch = !viewer.isError && !!permissions?.work?.read && !!permissions.connection?.read && !!permissions.data?.read;
    const sourceScope = viewer.data?.sourceScope?.read ?? null;
    const enabled = !!term && term === normalized && canSearch;
    const searchOlder = enabled && recents.hasMore && !projectId;
    const older = useQuery({
        queryKey: [...recents.searchKey, organizationId, viewer.data?.userId, term],
        queryFn: ({ signal }) => workRequest<{ works: AgentWorkSummary[] }>(`/api/data-agent?view=search&term=${encodeURIComponent(term)}`, undefined, signal),
        enabled: searchOlder,
        retry: false,
        gcTime: 0,
    });
    const matches = useQuery({
        queryKey: ['work-history-match', organizationId, viewer.data?.userId, term, projectId, sourceScope, !!permissions?.sql?.read],
        queryFn: async ({ signal }) => {
            const response = await fetch('/api/chat/search', {
                method: 'POST',
                cache: 'no-store',
                signal,
                headers: { 'x-dory-organization-id': organizationId, 'content-type': 'application/json' },
                body: JSON.stringify({ term, projectId }),
            });
            if (!response.ok) throw new Error('History search unavailable');
            return ((await response.json()) as { rows: WorkHistoryMatch[] }).rows;
        },
        enabled,
        retry: false,
        gcTime: 0,
        refetchInterval: 15000,
    });
    return {
        works: searchOlder ? older.data?.works : undefined,
        rows: enabled && matches.isSuccess ? matches.data : [],
        loading: !!normalized && (viewer.isLoading || (canSearch && (term !== normalized || matches.isPending)) || (searchOlder && older.isPending)),
        error: !!normalized && (viewer.isError || (enabled && matches.isError) || (searchOlder && older.isError)),
    };
}

export function WorkHistorySearch({
    rows,
    disabled,
    onSelect,
    activeIndex,
    scoped,
}: {
    rows: WorkHistoryMatch[];
    disabled: boolean;
    onSelect: (match: WorkHistoryMatch) => void;
    activeIndex: number;
    scoped: boolean;
}) {
    const t = useTranslations('WorkConversationActions');
    const active = useRef<HTMLButtonElement>(null);
    useEffect(() => {
        active.current?.scrollIntoView({ block: 'nearest' });
    }, [activeIndex, rows]);
    if (!rows.length) return null;
    const heading = t(scoped ? 'ProjectHistory' : 'History');
    return (
        <section aria-label={heading} data-testid="work-history-results" className="mb-3 max-h-60 overflow-auto border-b pb-1">
            <h3 className="mb-1 px-2 text-xs font-medium text-muted-foreground">{heading}</h3>
            {rows.map((match, index) => {
                const Icon = match.kind === 'message' ? MessageSquareText : match.kind === 'sql' ? SquareTerminal : Database;
                return (
                    <Button
                        key={JSON.stringify([match.sessionId, match.messageId, match.workId, match.querySession])}
                        ref={index === activeIndex ? active : null}
                        variant="ghost"
                        type="button"
                        className={`h-auto w-full justify-start gap-2 px-2 text-left text-xs ${index === activeIndex ? 'ring-1 ring-inset ring-ring' : ''}`}
                        disabled={disabled}
                        onClick={() => onSelect(match)}
                    >
                        <Icon className="size-3.5 shrink-0 text-muted-foreground" />
                        <span className="min-w-0 flex-1">
                            <span className="block truncate">{match.title || t('Message')}</span>
                            <span className="line-clamp-2 font-normal whitespace-normal text-muted-foreground break-words">{match.snippet}</span>
                        </span>
                    </Button>
                );
            })}
        </section>
    );
}
