'use client';

import { createContext, useContext, useMemo, useState, type ReactNode } from 'react';
import { atom, type PrimitiveAtom } from 'jotai';
import { parseAsString, useQueryStates } from 'nuqs';
import { usePathname } from 'next/navigation';
import { useFrameBridge } from '@/components/app-development/frame';
import { viewTarget } from '@/lib/apps/workspace';
import { hasRemoteConsole, type AppSession } from '@getdory/app-protocol';
import { createSnapshotSqlSource, createSqlSource, type HistoryEntry, type SqlSource } from '@/lib/apps/sql-source';
import type { SnapshotBinding } from '@/lib/apps/snapshot-tabs';
import type { SqlConsoleResultSnapshot } from '@/lib/client/sql-console-result-snapshot';
import { activeDatabaseAtom } from '@/shared/stores/app.store';
import { useDriverRequest } from './driver-query';

const Source = createContext<
    | (SqlSource & {
          snapshot?: SnapshotBinding;
          consoleView?: string;
          previewPath?: string;
          consoleUrl?: (organization: string, database?: string) => string;
          history: PrimitiveAtom<HistoryEntry[]>;
          results: PrimitiveAtom<Record<string, SqlConsoleResultSnapshot>>;
          databaseAtom: PrimitiveAtom<string>;
          slug?: string[];
      })
    | null
>(null);
export function useSqlSource() {
    return useContext(Source);
}
export function useDatabaseAtom() {
    return useSqlSource()?.databaseAtom ?? activeDatabaseAtom;
}

export function SqlSourceProvider({ session, snapshot, children }: { session: AppSession; snapshot?: SnapshotBinding; children: ReactNode }) {
    const [{ database, table }] = useQueryStates({ database: parseAsString, table: parseAsString });
    const [databaseAtom] = useState(() => atom(snapshot ? '' : (database ?? '')));
    const [results] = useState(() => atom<Record<string, SqlConsoleResultSnapshot>>(snapshot?.results ?? {}));
    const [history] = useState(() => atom<HistoryEntry[]>(snapshot?.initial.history ?? []));
    const { dev } = useFrameBridge();
    const path = usePathname();
    const previewPath = dev ? path : undefined;
    const devId = dev?.id;
    const consoleView = session.manifest.workspace.views.find(v => 'builtin' in v && v.builtin === 'dory.sql-console')?.id;
    const request = useDriverRequest(session.sessionId);
    const value = useMemo(() => {
        const slug = !snapshot && database ? ['database', encodeURIComponent(database), ...(table ? ['table', encodeURIComponent(table)] : [])] : undefined;
        const consoleUrl = hasRemoteConsole(session)
            ? (organization: string, database?: string) => viewTarget(organization, session, 'dory.sql-console', undefined, devId, undefined, database).url
            : undefined;
        const source = snapshot
            ? createSnapshotSqlSource(session.connection.id, session.sessionId, request, snapshot.pinned)
            : createSqlSource(session.connection.id, session.sessionId, request);
        return { previewPath, consoleUrl, ...source, snapshot, databaseAtom, slug, consoleView, history, results };
    }, [session, snapshot, devId, previewPath, request, databaseAtom, database, table, consoleView, history, results]);
    return <Source.Provider value={value}>{children}</Source.Provider>;
}
