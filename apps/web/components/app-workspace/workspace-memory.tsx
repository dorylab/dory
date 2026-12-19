'use client';

import { createContext, useContext, useMemo, type ReactNode } from 'react';
import { useParams } from 'next/navigation';
import { atom, useStore, type PrimitiveAtom } from 'jotai';
import { hasSnapshotConsole, type AppSession } from '@getdory/app-protocol';
import { useCurrentOrganizationAccess } from '@/app/(app)/[organization]/components/organization-context';
import type { Draft } from '@/app/(app)/[organization]/[connectionId]/sql-console/snapshot-workspace';
import { snapshotIdentity } from '@/lib/apps/snapshot-draft';
import { useDevelopment } from '@/components/app-development/host';
import { usePluginSession } from './session';

type Memory = { identity: string; draft: Draft };
type ExplorerPosition = { database?: string; table: string; offsets: number[]; limit: number };
type WorkspaceMemory = {
    sql: PrimitiveAtom<Memory | null> | null;
    filter: PrimitiveAtom<string>;
    expanded: PrimitiveAtom<boolean>;
    tab: PrimitiveAtom<'structure' | 'data'>;
    page: PrimitiveAtom<ExplorerPosition | null>;
};
const NativeMemory = createContext<WorkspaceMemory | null>(null);

// Keep drafts and result rows in RAM only while navigating this connection.
// The shell outlives individual driver sessions, including in development.
export function WorkspaceMemoryProvider({ children }: { children: ReactNode }) {
    const { connectionId, devId, standaloneAppId } = useParams<{ connectionId?: string; devId?: string; standaloneAppId?: string }>();
    const { data: user } = useCurrentOrganizationAccess();
    const installed = usePluginSession();
    const dev = useDevelopment();
    const active = devId ? dev : installed;
    const denied = !!active?.error || !!(active?.session && !hasSnapshotConsole(active.session));
    const scope =
        !devId && !connectionId && !standaloneAppId
            ? null
            : JSON.stringify([user?.organizationId, user?.userId, connectionId, devId, standaloneAppId, dev?.active?.revision, user?.permissions.sql?.read, !!active?.error]);
    const explorer = useMemo(
        () =>
            scope
                ? {
                      filter: atom(''),
                      expanded: atom(true),
                      tab: atom<'structure' | 'data'>('data'),
                      page: atom<ExplorerPosition | null>(null),
                  }
                : null,
        [scope],
    );
    const sql = useMemo(() => (scope && !denied ? atom<Memory | null>(null) : null), [scope, denied]);
    const memory = useMemo(() => explorer && { ...explorer, sql }, [explorer, sql]);
    return <NativeMemory.Provider value={memory}>{children}</NativeMemory.Provider>;
}

export function useWorkspaceMemory() {
    const memory = useContext(NativeMemory);
    if (!memory) throw Error('Missing WorkspaceMemoryProvider');
    return memory;
}

export function useSnapshotMemory(session: AppSession) {
    const { sql: memory } = useWorkspaceMemory();
    const store = useStore();
    const identity = snapshotIdentity(session);
    return useMemo(() => {
        if (!memory) throw Error('Missing snapshot access');
        return {
            read() {
                const current = store.get(memory);
                return current?.identity === identity ? current.draft : null;
            },
            save(draft: Draft) {
                store.set(memory, { identity, draft });
            },
        };
    }, [memory, store, identity]);
}
