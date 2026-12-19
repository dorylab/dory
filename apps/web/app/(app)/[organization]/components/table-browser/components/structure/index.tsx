'use client';

import { useSqlSource } from '@/components/app-workspace/sql-source';
import { useMemo } from 'react';
import { useAtomValue } from 'jotai';
import { ColumnsSection } from './columns-section';
import { PropertiesSection, TableProperties } from './properties-section';
import { DdlSection } from './ddl-section';
import { ScrollArea } from '@/registry/new-york-v4/ui/scroll-area';
import { currentConnectionAtom } from '@/shared/stores/app.store';
import { useTableColumnInsightsQuery, useTableDdlQuery, useTablePropertiesQuery, useTableStructureColumnsQuery } from '../table-queries';

type TableStructureProps = {
    databaseName?: string;
    tableName?: string;
};

export default function TableStructure({ databaseName, tableName }: TableStructureProps) {
    const currentConnection = useAtomValue(currentConnectionAtom);
    const source = useSqlSource();
    const connectionId = source?.connectionId ?? currentConnection?.connection?.id;

    const columnsQuery = useTableStructureColumnsQuery({
        databaseName,
        tableName,
        connectionId,
    });
    const baseColumns = useMemo(() => columnsQuery.data?.columns ?? [], [columnsQuery.data]);
    const columnInsightsQuery = useTableColumnInsightsQuery({
        databaseName,
        tableName,
        connectionId,
        dbType: currentConnection?.connection?.type,
        columns: baseColumns,
    });
    const propertiesQuery = useTablePropertiesQuery({ databaseName, tableName, connectionId });
    const ddlQuery = useTableDdlQuery({ databaseName, tableName, connectionId });

    const columns = useMemo(() => {
        if (!baseColumns.length) {
            return [];
        }

        const tags = columnInsightsQuery.data?.tags ?? {};
        const summaries = columnInsightsQuery.data?.summaries ?? {};

        return baseColumns.map(col => {
            const key = col.name.toLowerCase();
            const hasSummary = Object.prototype.hasOwnProperty.call(summaries, key);

            return {
                ...col,
                semanticTags: tags[key] ?? [],
                semanticSummary: hasSummary ? (summaries[key] ?? null) : null,
            };
        });
    }, [baseColumns, columnInsightsQuery.data]);
    const tableProperties: TableProperties | null = propertiesQuery.data ?? null;
    const ddl = ddlQuery.data ?? null;

    const loadingColumns = columnsQuery.isLoading;
    const loadingTableProperties = propertiesQuery.isLoading;
    const loadingDdl = ddlQuery.isLoading;

    return (
        <ScrollArea className="h-full pr-3">
            <div className="space-y-6 pb-6">
                <ColumnsSection tableName={tableName} loading={loadingColumns} columns={columns} />
                {!source && <PropertiesSection properties={tableProperties} loading={loadingTableProperties} />}
                {/* <ConstraintsSection constraints={constraints} /> */}
                {!source && <DdlSection ddl={ddl} loading={loadingDdl} connectionType={currentConnection?.connection?.type} />}
            </div>
        </ScrollArea>
    );
}
