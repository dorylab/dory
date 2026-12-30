import { requestToken } from '@/lib/apps/frame';
import type { TableContextTarget } from '@/components/table-context-menu/types';

const SQL_CONSOLE_HANDOFF_KEY = 'sql-console:pending-table-action';

type OpenFileTable = { connectionId: string; kind: 'open-table'; tableName: string; label: string; database: string };
export type SqlConsoleTableHandoff =
    | (OpenFileTable & { id: string })
    | { id: string; connectionId: string; kind: 'generated-query'; sql: string }
    | {
          id: string;
          connectionId: string;
          kind: 'new-query';
      }
    | {
          id: string;
          connectionId: string;
          kind: 'quick-query';
          target: TableContextTarget;
      };

type SqlConsoleTableHandoffInput =
    | OpenFileTable
    | { connectionId: string; kind: 'generated-query'; sql: string }
    | {
          connectionId: string;
          kind: 'new-query';
      }
    | {
          connectionId: string;
          kind: 'quick-query';
          target: TableContextTarget;
      };

export function writeSqlConsoleTableHandoff(action: SqlConsoleTableHandoffInput) {
    const payload = { ...action, id: requestToken() } as SqlConsoleTableHandoff;
    sessionStorage.setItem(SQL_CONSOLE_HANDOFF_KEY, JSON.stringify(payload));
}

export function consumeSqlConsoleTableHandoff(connectionId: string): SqlConsoleTableHandoff | null {
    const raw = sessionStorage.getItem(SQL_CONSOLE_HANDOFF_KEY);
    if (!raw) return null;

    sessionStorage.removeItem(SQL_CONSOLE_HANDOFF_KEY);
    try {
        const parsed = JSON.parse(raw) as Partial<SqlConsoleTableHandoff>;
        if (
            !parsed.id ||
            parsed.connectionId !== connectionId ||
            (parsed.kind !== 'open-table' && parsed.kind !== 'new-query' && parsed.kind !== 'quick-query' && parsed.kind !== 'generated-query')
        )
            return null;
        if (parsed.kind === 'open-table' && ![parsed.tableName, parsed.label, parsed.database].every(value => typeof value === 'string' && value.trim())) return null;
        if (parsed.kind === 'generated-query' && (typeof parsed.sql !== 'string' || !parsed.sql.trim())) return null;
        if (parsed.kind === 'quick-query' && !parsed.target) return null;
        return parsed as SqlConsoleTableHandoff;
    } catch {
        return null;
    }
}
