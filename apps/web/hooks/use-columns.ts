import { useSqlSource } from '@/components/app-workspace/sql-source';
import { useAtom, useAtomValue } from 'jotai';
import { buildColumnCacheKey } from '@/app/(app)/[organization]/components/table-browser/utils';
import { columnsAtom, columnsCacheAtom, currentConnectionAtom } from '@/shared/stores/app.store';
import { executeActionClient } from '@/lib/actions/client';
import type { TableColumn } from '@/app/(app)/[organization]/components/sql-console-sidebar/types';

export function useColumns(scopedConnectionId?: string) {
    const source = useSqlSource();
    const [tableColumns, setTableColumns] = useAtom(columnsAtom);
    const [columnsCache, setColumnsCache] = useAtom(columnsCacheAtom);
    const currentConnection = useAtomValue(currentConnectionAtom);

    const refresh = async (database: string, table: string, force = false) => {
        const connectionId = scopedConnectionId ?? source?.connectionId ?? currentConnection?.connection?.id;
        if (!connectionId) {
            return;
        }
        if (!database) {
            console.log('no database provided');
            return;
        }
        if (!table) {
            console.log('no table provided');
            return;
        }

        const cacheKey = buildColumnCacheKey(source?.sessionId ?? connectionId, database, table);
        const cachedColumns = cacheKey ? (columnsCache[cacheKey]?.columns ?? null) : null;
        if (cachedColumns && !force) {
            setTableColumns(cachedColumns);
            return cachedColumns;
        }

        const res = source
            ? { columns: await source.columns(database, table) }
            : await executeActionClient<{ columns: TableColumn[] }>('schema.describeTable', { connectionId, database, table }, { currentConnectionId: connectionId });
        const columns = res.columns || [];
        setTableColumns(columns);
        if (cacheKey) {
            setColumnsCache(prev => ({
                ...prev,
                [cacheKey]: { columns, updatedAt: Date.now() },
            }));
        }
        return columns;
    };

    return {
        tableColumns,
        refresh,
    };
}
