'use client';

import { createContext, useContext, useMemo, useState, type ReactNode } from 'react';
import { atom, type PrimitiveAtom } from 'jotai';
import { parseAsString, useQueryStates } from 'nuqs';
import { usePathname } from 'next/navigation';
import { useFrameBridge } from '@/components/app-development/frame';
import { viewTarget } from '@/lib/apps/workspace';
import { hasRemoteConsole, type AppSession } from '@getdory/app-protocol';
import { createSqlSource, type SqlSource } from '@/lib/apps/sql-source';
import type { SqlConsoleResultSnapshot } from '@/lib/client/sql-console-result-snapshot';
import { activeDatabaseAtom } from '@/shared/stores/app.store';
import { useDriverRequest } from './driver-query';

type HistoryEntry = { id: string; sql_text: string; status: 'success' | 'error' | 'canceled'; duration_ms?: number | null; subtitle?: string; created_at: string };
const Source = createContext<
    | (SqlSource & {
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

export function SqlSourceProvider({ session, children }: { session: AppSession; children: ReactNode }) {
    const [{ database, table }] = useQueryStates({ database: parseAsString, table: parseAsString });
    const [databaseAtom] = useState(() => atom(database ?? ''));
    const [results] = useState(() => atom<Record<string, SqlConsoleResultSnapshot>>({}));
    const [history] = useState(() => atom<HistoryEntry[]>([]));
    const { dev } = useFrameBridge();
    const path = usePathname();
    const previewPath = dev ? path : undefined;
    const devId = dev?.id;
    const consoleView = session.manifest.workspace.views.find(v => 'builtin' in v && v.builtin === 'dory.sql-console')?.id;
    const request = useDriverRequest(session.sessionId);
    const value = useMemo(() => {
        const slug = database ? ['database', encodeURIComponent(database), ...(table ? ['table', encodeURIComponent(table)] : [])] : undefined;
        const consoleUrl = hasRemoteConsole(session)
            ? (organization: string, database?: string) => viewTarget(organization, session, 'dory.sql-console', undefined, devId, undefined, database).url
            : undefined;
        return { previewPath, consoleUrl, ...createSqlSource(session.connection.id, session.sessionId, request), databaseAtom, slug, consoleView, history, results };
    }, [session, devId, previewPath, request, databaseAtom, database, table, consoleView, history, results]);
    return <Source.Provider value={value}>{children}</Source.Provider>;
}
