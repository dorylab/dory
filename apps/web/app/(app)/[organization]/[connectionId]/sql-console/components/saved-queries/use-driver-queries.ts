'use client';

import { useQuery, useQueryClient, useMutation } from '@tanstack/react-query';
import { z } from 'zod';
import { useFrameBridge } from '@/components/app-development/frame';
import { useSqlSource } from '@/components/app-workspace/sql-source';
import { useOrganizationPermissions } from '@/app/(app)/[organization]/components/organization-context';

const entry = z.object({ id: z.string(), title: z.string(), description: z.string(), sqlText: z.string(), database: z.string() });
type Entry = z.infer<typeof entry>;

// Store only explicit saves in the user's built-in console view, never in the app's iframe or the server connection library.
export function useDriverQueries() {
    const plugin = useSqlSource();
    // Snapshots keep versioned entries in a different format in the same view.
    const source = plugin?.snapshot ? null : plugin;
    const { bridge } = useFrameBridge();
    const client = useQueryClient();
    const canWrite = useOrganizationPermissions()?.workspace.write;
    const key = ['driver-queries', source?.sessionId];
    const list = useQuery({
        queryKey: key,
        enabled: !!source?.consoleView && !!bridge,
        staleTime: Infinity,
        gcTime: 0,
        retry: false,
        queryFn: async () => {
            if (!source?.consoleView || !bridge) throw Error('SESSION_CLOSED');
            const state = await bridge.getState(source.sessionId, source.consoleView);
            return { ...state, queries: entry.array().parse(state.queries ?? []) };
        },
    });
    const change = useMutation({
        scope: { id: 'driver-queries:' + source?.sessionId },
        mutationFn: async (update: (items: Entry[]) => Entry[]) => {
            const current = client.getQueryData<NonNullable<typeof list.data>>(key);
            if (!source?.consoleView || !bridge || !current || !canWrite) throw Error('FORBIDDEN');
            const next = { ...current, queries: update(current.queries) };
            await bridge.setState(source.sessionId, source.consoleView, next);
            client.setQueryData(key, next);
        },
    });
    return {
        items: list.data?.queries ?? [],
        ready: !!canWrite && !!list.data && !change.isPending,
        error: change.error ?? list.error,
        save: (item: Omit<Entry, 'id'>) => change.mutateAsync(items => [{ ...item, id: crypto.randomUUID() }, ...items]),
        remove: (id: string) => change.mutate(items => items.filter(item => item.id !== id)),
    };
}
