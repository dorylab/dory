'use client';

import { useEffect, useEffectEvent, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { AppSession } from '@getdory/app-protocol';
import { Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';

import { useCurrentOrganizationAccess } from '@/app/(app)/[organization]/components/organization-context';
import { useFrameBridge } from '@/components/app-development/frame';
import { AuthLinkSheet } from '@/components/auth/auth-link-sheet';
import { SqlSaveAction } from '@/components/sql-workspace/sql-query-pane';
import { executeActionClient } from '@/lib/actions/client';
import { authClient } from '@/lib/auth-client';
import { requiresAccountForSavedQueries } from '@/lib/auth/local-user';
import { Button } from '@/registry/new-york-v4/ui/button';
import { HoverCard, HoverCardTrigger } from '@/registry/new-york-v4/ui/hover-card';
import { SaveSqlDialog } from '../copilot-modes/save-sql-dialog';
import { QueryPreview, QuerySummary, summarizeSql } from './query-sidebar';
import { SavedQueriesSidebar, type SavedQueryItem } from './saved-queries-sidebar';
import { restoreSnapshotQuery, sameSnapshotQuery, snapshotQueryContext, type SnapshotEntry as Entry } from './snapshot-query';

type Props = { session: AppSession; saved: Entry[] };
const sourceTitle = (entry: Entry) => entry.sources.map(src => src.table + ' v' + src.version).join(' · ');

export function SnapshotSavedQueries({
    session,
    saved,
    history,
    saving,
    onOpen,
    onRemove,
}: Props & { history: Entry[]; saving: boolean; onOpen: (entry: Entry) => void; onRemove: (entry: Entry) => void }) {
    const { dev } = useFrameBridge();
    const { data: access } = useCurrentOrganizationAccess();
    const t = useTranslations();
    const connectionId = session.connection.id;
    function open(item: SavedQueryItem) {
        const entry = restoreSnapshotQuery(item, connectionId);
        if (!entry) {
            toast.error(t('SnapshotConsole.unavailable'));
            return;
        }
        onOpen(entry);
    }

    // Prior releases stored personal queries in the view state. Keep these
    // separate from server IDs and never implicitly publish or migrate them.
    function localQueries(search: string) {
        const keyword = summarizeSql(search).toLowerCase();
        const rows = saved.filter(entry => !keyword || [entry.title, sourceTitle(entry), entry.sql].some(value => value && summarizeSql(value).toLowerCase().includes(keyword)));
        if (!rows.length) return null;
        return rows.map((entry, index) => {
            const label = sourceTitle(entry);
            const title = entry.title || label;
            return (
                <HoverCard key={index + title}>
                    <HoverCardTrigger
                        delay={200}
                        closeDelay={120}
                        render={
                            <div className="group flex w-full items-start gap-1.5 rounded-md border border-transparent px-2 py-1.5 hover:border-muted-foreground/20 hover:bg-muted/40" />
                        }
                    >
                        <QuerySummary title={title} sql={entry.sql} onSelect={() => onOpen(entry)} />
                        <Button
                            size="icon-xs"
                            variant="ghost"
                            className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
                            disabled={saving || !access?.permissions.workspace.write}
                            aria-label={t('SqlConsole.SavedQueries.Delete')}
                            onClick={() => onRemove(entry)}
                        >
                            <Trash2 />
                        </Button>
                    </HoverCardTrigger>
                    <QueryPreview title={title} subtitle={entry.title ? label : undefined} sql={entry.sql}>
                        {entry.description && <p className="text-sm">{entry.description}</p>}
                    </QueryPreview>
                </HoverCard>
            );
        });
    }

    return (
        <SavedQueriesSidebar
            key={session.sessionId}
            connectionId={connectionId}
            snapshotSessionId={session.sessionId}
            onSelect={open}
            localOnly={Boolean(dev)}
            includeKnowledge={!dev && Boolean(access?.permissions.knowledge.read)}
            additionalQueries={localQueries}
            history={history.map((entry, i) => ({
                id: String(i),
                status: 'success',
                sql_text: entry.sql,
                subtitle: sourceTitle(entry),
                context: snapshotQueryContext(entry),
            }))}
        />
    );
}

export function SnapshotSaveQuery({
    session,
    saved,
    disabled,
    defaultTitle,
    getQuery,
    onLegacySave,
}: Props & { disabled: boolean; defaultTitle?: string; getQuery: () => Entry; onLegacySave: (entry: Entry) => Promise<void> }) {
    const { dev } = useFrameBridge();
    const t = useTranslations('SnapshotConsole');
    const { data: access } = useCurrentOrganizationAccess();
    const { data: auth } = authClient.useSession();
    const requiresSignIn = requiresAccountForSavedQueries(auth?.user);
    const [authOpen, setAuthOpen] = useState(false);
    const [pending, setPending] = useState<Entry | null>(null);
    const connectionId = session.connection.id;
    const enabled = !dev && !requiresSignIn && Boolean(access?.permissions.workspace.read);
    const { data, refetch } = useQuery({
        queryKey: ['snapshot-saved-queries', access?.organizationId, access?.userId, connectionId, session.sessionId],
        enabled,
        queryFn: ({ signal }) =>
            executeActionClient<{ savedQueries: SavedQueryItem[] }>(
                'savedQuery.list',
                { connectionId, limit: 100 },
                { currentConnectionId: connectionId, organizationId: access?.organizationId, snapshotSessionId: session.sessionId, signal },
            ),
    });
    useEffect(() => {
        if (!enabled) return;
        const update = () => void refetch();
        window.addEventListener('saved-queries-updated', update);
        return () => window.removeEventListener('saved-queries-updated', update);
    }, [enabled, refetch]);

    const blocked = disabled || (!requiresSignIn && !access?.permissions.workspace.write);
    function read() {
        if (blocked) return null;
        try {
            return getQuery();
        } catch {
            return null;
        }
    }
    const current = read();
    const entries = useMemo(() => data?.savedQueries.map(item => restoreSnapshotQuery(item, connectionId)) ?? [], [data, connectionId]);
    const isSaved = current && (dev ? saved : entries).some(entry => sameSnapshotQuery(current, entry));
    function requestSave() {
        if (blocked || pending) return;
        if (requiresSignIn) return setAuthOpen(true);
        const entry = read();
        if (!entry) return void toast.error(t('saveError'));
        setPending(entry);
    }
    const onShortcut = useEffectEvent((event: KeyboardEvent) => {
        if (event.defaultPrevented || !(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 's') return;
        event.preventDefault();
        if (!document.querySelector('[role="dialog"]')) requestSave();
    });
    useEffect(() => {
        const handle = (event: KeyboardEvent) => onShortcut(event);
        window.addEventListener('keydown', handle);
        return () => window.removeEventListener('keydown', handle);
    }, []);

    return (
        <>
            <SqlSaveAction onSave={requestSave} disabled={blocked} saved={Boolean(isSaved)} />
            {pending && (
                <SaveSqlDialog
                    open
                    onOpenChange={open => !open && setPending(null)}
                    connectionId={connectionId}
                    snapshotSessionId={session.sessionId}
                    context={snapshotQueryContext(pending)}
                    allowKnowledge={Boolean(access?.permissions.knowledge.read && access.permissions.knowledge.write)}
                    defaultTitle={defaultTitle}
                    getSqlText={() => pending.sql}
                    onLocalSave={dev ? values => onLegacySave({ ...values, sources: pending.sources }) : undefined}
                />
            )}
            {authOpen && <AuthLinkSheet open onOpenChange={setAuthOpen} callbackURL={location.pathname + location.search} />}
        </>
    );
}
