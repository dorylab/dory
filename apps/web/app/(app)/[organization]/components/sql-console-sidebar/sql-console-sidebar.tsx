'use client';

import { useDatabaseAtom, useSqlSource } from '@/components/app-workspace/sql-source';
import { useDeferredValue, useEffect, useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useOrganizationId } from '@/app/(app)/[organization]/components/organization-context';
import { useAtom, useAtomValue } from 'jotai';
import { SqlSourceSidebar } from '@/components/sql-workspace/sql-source-sidebar';
import { useDatabases } from '@/hooks/use-databases';
import { useTables } from '@/hooks/use-tables';
import { useColumns } from '@/hooks/use-columns';
import { useSchemas } from '@/hooks/use-schemas';
import { driverSupportsDataImport } from '@/lib/client/import-capabilities';
import { currentConnectionAtom } from '@/shared/stores/app.store';
import { getSidebarConfig } from './sidebar-config';
import type { RenameTablePayload, SQLConsoleSidebarProps, SidebarOption, SidebarTableItem, TableActionPayload, TableColumn } from './types';
import { buildScopedTableKey, getInitialDatabase, isHiddenDatabase, matchesFilter, normalizeOption, toSidebarTableItem } from './utils';

function parseConnectionOptions(raw: unknown): Record<string, unknown> {
    if (!raw) return {};
    if (typeof raw === 'object' && !Array.isArray(raw)) return raw as Record<string, unknown>;
    if (typeof raw !== 'string') return {};
    try {
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
    } catch {
        return {};
    }
}

function isLocalFilesDatasetConnection(options: Record<string, unknown>) {
    return options.managedBy === 'local-files' && options.mode === 'localFilesDataset';
}

function getOpenFilesTableLabel(tableName: string) {
    const parts = tableName.split('.');
    return parts[parts.length - 1] || tableName;
}

export function SQLConsoleSidebar({
    source,
    onOpenTableTab,
    onOpenQueryConsole,
    onQueryTable,
    onRenameTable,
    onImportTable,
    onSelectTable,
    selectedTable,
    selectedDatabase,
    onSelectDatabase,
}: SQLConsoleSidebarProps) {
    const plugin = useSqlSource();
    const [localFilter, setFilter] = useState('');
    const [isRefreshing, setIsRefreshing] = useState(false);
    const deferredFilter = useDeferredValue(localFilter);
    const [globalDatabase, setGlobalDatabase] = useAtom(useDatabaseAtom());
    const globalConnection = useAtomValue(currentConnectionAtom);
    const activeDatabase = source?.database ?? globalDatabase;
    const setActiveDatabase = source?.setDatabase ?? setGlobalDatabase;
    const currentConnection = plugin ? undefined : source ? source.connection : globalConnection;
    const organizationId = useOrganizationId();
    const queryClient = useQueryClient();
    const connectionId = source?.connectionId ?? plugin?.connectionId ?? currentConnection?.connection?.id;
    const identityId = currentConnection?.identities?.find(identity => identity.isDefault)?.id;
    const scopeKey = JSON.stringify([organizationId, connectionId, identityId]);
    const sidebarConfig = useMemo(() => getSidebarConfig(currentConnection?.connection?.type), [currentConnection?.connection?.type]);
    const isLocalFilesDataset = useMemo(
        () => isLocalFilesDatasetConnection(parseConnectionOptions(currentConnection?.connection?.options)),
        [currentConnection?.connection?.options],
    );

    const { databases, loading: databasesLoading, error: databasesError } = useDatabases(source?.connectionId);

    const databaseOptions = useMemo(
        () =>
            (databases ?? [])
                .map(database => normalizeOption(database))
                .filter((database): database is SidebarOption => Boolean(database))
                .filter(database => plugin || !isHiddenDatabase(database.value, sidebarConfig)),
        [databases, sidebarConfig, plugin],
    );

    useEffect(() => {
        if (!databaseOptions.length || (source && activeDatabase)) return;
        const initialDatabase = getInitialDatabase(databaseOptions, currentConnection?.connection?.database);
        if (!initialDatabase) return;

        const hasActiveDatabase = activeDatabase && databaseOptions.some(database => database.value === activeDatabase);
        if (hasActiveDatabase) return;

        setActiveDatabase(initialDatabase);
        onSelectDatabase?.(initialDatabase);
    }, [activeDatabase, currentConnection?.connection?.database, databaseOptions, onSelectDatabase, setActiveDatabase, source]);

    const { tables, loading: tablesLoading, refresh: refreshTables } = useTables(activeDatabase, source?.connectionId);
    const { schemas, refresh: refreshSchemas } = useSchemas(activeDatabase, sidebarConfig.supportsSchemas, source?.connectionId);
    const { refresh: getTableColumns } = useColumns(source?.connectionId);

    const [schemaSelection, setSchemaSelection] = useState<{ database: string; preferredSchema?: string | null; schema: string }>();
    const setActiveSchema = (schema: string) => setSchemaSelection({ database: activeDatabase, preferredSchema: source?.preferredSchema, schema });
    const [expandedTableKeys, setExpandedTableKeys] = useState<Set<string>>(new Set());
    const [columnsByTableKey, setColumnsByTableKey] = useState<Record<string, TableColumn[]>>({});
    const [loadingTableKeys, setLoadingTableKeys] = useState<Set<string>>(new Set());

    const schemaOptions = useMemo(() => schemas.toSorted((left, right) => left.label.localeCompare(right.label)), [schemas]);
    const preferredSchema = useMemo(() => {
        const defaultIdentity = currentConnection?.identities?.find(identity => identity.isDefault) ?? currentConnection?.identities?.[0];
        return defaultIdentity?.username?.trim() || sidebarConfig.defaultSchemaName || '';
    }, [currentConnection?.identities, sidebarConfig.defaultSchemaName]);

    const selectedSchema = schemaSelection?.database === activeDatabase && schemaSelection?.preferredSchema === source?.preferredSchema ? schemaSelection?.schema : undefined;
    const activeSchema =
        schemaOptions.find(schema => schema.value === selectedSchema)?.value ??
        schemaOptions.find(schema => schema.value === source?.preferredSchema)?.value ??
        schemaOptions.find(schema => schema.value.toLowerCase() === preferredSchema.toLowerCase())?.value ??
        schemaOptions.find(schema => schema.value === sidebarConfig.defaultSchemaName)?.value ??
        schemaOptions[0]?.value ??
        '';

    const filteredTables = useMemo(() => {
        const normalizedFilter = deferredFilter.trim().toLowerCase();

        return (tables ?? [])
            .map(table => toSidebarTableItem(table, sidebarConfig))
            .filter((table): table is SidebarTableItem => Boolean(table))
            .map(table => (isLocalFilesDataset ? { ...table, label: getOpenFilesTableLabel(table.value) } : table))
            .map(table => ({
                ...table,
                key: scopeKey + buildScopedTableKey(activeDatabase, table.value),
            }))
            .filter(table => {
                if (!sidebarConfig.supportsSchemas || !activeSchema) {
                    return true;
                }

                return table.schemaName === activeSchema;
            })
            .filter(table => matchesFilter(table.value, table.label, normalizedFilter));
    }, [activeDatabase, activeSchema, deferredFilter, isLocalFilesDataset, sidebarConfig, tables, scopeKey]);

    const handleDatabaseChange = (database: string) => {
        setActiveDatabase(database);
        setSchemaSelection(undefined);
        onSelectDatabase?.(database);
    };

    const handleRefresh = async () => {
        if (!activeDatabase || isRefreshing) {
            return;
        }

        setIsRefreshing(true);
        queryClient.removeQueries({ queryKey: ['column-fields', organizationId, connectionId, identityId, activeDatabase] });
        setExpandedTableKeys(new Set());
        setColumnsByTableKey({});
        setLoadingTableKeys(new Set());

        try {
            await Promise.all([refreshTables(), sidebarConfig.supportsSchemas ? refreshSchemas() : Promise.resolve()]);
        } finally {
            setIsRefreshing(false);
        }
    };

    const handleRenameTable = async (payload: RenameTablePayload) => {
        await onRenameTable?.(payload);
        setExpandedTableKeys(prev => {
            const next = new Set(prev);
            if (payload.database) {
                next.delete(scopeKey + buildScopedTableKey(payload.database, payload.tableName));
            }
            return next;
        });
        setColumnsByTableKey(prev => {
            if (!payload.database) return prev;
            const next = { ...prev };
            delete next[scopeKey + buildScopedTableKey(payload.database, payload.tableName)];
            return next;
        });
        await refreshTables();
    };

    const toTableActionPayload = (table: SidebarTableItem): TableActionPayload => ({
        database: activeDatabase,
        schema: table.schemaName,
        tableName: table.value,
        tabLabel: table.label,
    });

    const toggleTableExpansion = async (table: SidebarTableItem) => {
        const scopedTableKey = table.key;

        setExpandedTableKeys(prev => {
            const next = new Set(prev);
            if (next.has(scopedTableKey)) {
                next.delete(scopedTableKey);
                return next;
            }

            next.add(scopedTableKey);
            return next;
        });

        if (columnsByTableKey[scopedTableKey]) {
            return;
        }

        setLoadingTableKeys(prev => {
            const next = new Set(prev);
            next.add(scopedTableKey);
            return next;
        });

        try {
            const columns = await getTableColumns(activeDatabase, table.value, true);
            setColumnsByTableKey(prev => ({
                ...prev,
                [scopedTableKey]: columns || [],
            }));
        } catch (error) {
            console.error(`Failed to fetch columns for ${table.value}:`, error);
        } finally {
            setLoadingTableKeys(prev => {
                const next = new Set(prev);
                next.delete(scopedTableKey);
                return next;
            });
        }
    };

    return (
        <SqlSourceSidebar
            database={
                isLocalFilesDataset
                    ? undefined
                    : { value: activeDatabase, databases: databaseOptions, onChange: handleDatabaseChange, loading: databasesLoading, error: databasesError }
            }
            schema={sidebarConfig.supportsSchemas ? { value: activeSchema, schemas: schemaOptions, onChange: setActiveSchema } : undefined}
            filter={localFilter}
            onFilterChange={setFilter}
            refreshing={isRefreshing}
            refreshDisabled={!activeDatabase}
            onRefresh={() => void handleRefresh()}
            tableList={{
                fieldScope: connectionId && !plugin ? { organizationId, connectionId, identityId, database: activeDatabase } : undefined,
                tables: filteredTables,
                loading: tablesLoading,
                activeDatabase,
                selectedTable,
                selectedDatabase,
                expandedTableKeys,
                loadingTableKeys,
                columnsByTableKey,
                onToggleTable: toggleTableExpansion,
                onSelectTable,
                onOpenTableTab,
                onOpenQueryConsole,
                onQueryTable,
                onRenameTable: onRenameTable ? handleRenameTable : undefined,
                onImportTable: driverSupportsDataImport(currentConnection?.connection?.type) ? onImportTable : undefined,
                getTableActionPayload: toTableActionPayload,
            }}
        />
    );
}
