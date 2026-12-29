'use client';

import { useQuery } from '@tanstack/react-query';
import { GitCompareArrows } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useQueryStates } from 'nuqs';

import { useOrganizationId } from '@/app/(app)/[organization]/components/organization-context';
import { executeActionClient } from '@/lib/actions/client';
import { dataCompareEntryParsers } from '@/lib/data-compare/entry-query';
import type { DataCompareEndpoint } from '@/lib/data-compare/schema';
import { Alert, AlertDescription } from '@/registry/new-york-v4/ui/alert';
import { Label } from '@/registry/new-york-v4/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/registry/new-york-v4/ui/select';
import type { ConnectionListItem } from '@dory/shared/types/connections';

import { ComparisonRun } from './comparison-run';

type Option = { value: string; label: string };

function ObjectPicker({
    side,
    value,
    onChange,
    connections,
    disabled,
}: {
    side: 'source' | 'target';
    value: DataCompareEndpoint;
    onChange: (endpoint: DataCompareEndpoint) => void;
    connections: Option[];
    disabled: boolean;
}) {
    const t = useTranslations('DataCompare');
    const organizationId = useOrganizationId();
    const connectionId = value.connectionId;
    const connectionAllowed = connections.some(option => option.value === connectionId);
    const databases = useQuery({
        queryKey: ['data-compare', 'databases', organizationId, connectionId],
        enabled: connectionAllowed,
        retry: false,
        queryFn: ({ signal }) => executeActionClient<{ databases: Option[] }>('schema.listDatabases', { connectionId }, { organizationId, signal }),
    });
    const databaseAllowed = databases.data?.databases.some(database => database.value === value.database);
    const tables = useQuery({
        queryKey: ['data-compare', 'tables', organizationId, connectionId, value.database],
        enabled: connectionAllowed && Boolean(databaseAllowed),
        retry: false,
        queryFn: ({ signal }) => executeActionClient<{ tables: { name: string }[] }>('schema.listTables', { connectionId, database: value.database }, { organizationId, signal }),
    });
    return (
        <section className="space-y-4 rounded-xl border bg-card p-5">
            <h2 className="font-semibold">{t(side)}</h2>
            <Picker
                id={`${side}-connection`}
                label={t('connection')}
                options={connections}
                value={value.connectionId}
                disabled={disabled}
                onChange={connectionId => onChange({ connectionId, database: '', table: '' })}
            />
            <Picker
                id={`${side}-database`}
                label={t('database')}
                options={databases.data?.databases ?? []}
                value={value.database}
                disabled={disabled || !connectionAllowed || databases.isPending}
                onChange={database => onChange({ ...value, database, table: '' })}
            />
            <Picker
                id={`${side}-table`}
                label={t('table')}
                options={tables.data?.tables.map(table => ({ value: table.name, label: table.name })) ?? []}
                value={value.table}
                disabled={disabled || !databaseAllowed || tables.isPending}
                onChange={table => onChange({ ...value, table })}
            />
            {(databases.isLoading || tables.isLoading) && (
                <p role="status" className="text-sm text-muted-foreground">
                    {t('loading')}
                </p>
            )}
            {(databases.isError || tables.isError) && (
                <p role="alert" className="text-sm text-destructive">
                    {t('ReadFailed')}
                </p>
            )}
        </section>
    );
}

function Picker({
    id,
    label,
    options,
    value,
    onChange,
    disabled,
}: {
    id: string;
    label: string;
    options: Option[];
    value: string;
    onChange: (value: string) => void;
    disabled: boolean;
}) {
    const t = useTranslations('DataCompare');
    return (
        <div className="space-y-2">
            <Label htmlFor={id}>{label}</Label>
            <Select value={options.some(option => option.value === value) ? value : ''} onValueChange={value => value !== null && onChange(value)} disabled={disabled}>
                <SelectTrigger id={id} className="w-full">
                    <SelectValue placeholder={t('select')} />
                </SelectTrigger>
                <SelectContent>
                    {options.map(option => (
                        <SelectItem key={option.value} value={option.value}>
                            {option.label}
                        </SelectItem>
                    ))}
                </SelectContent>
            </Select>
        </div>
    );
}

export default function DataComparePage() {
    const t = useTranslations('DataCompare');
    const organizationId = useOrganizationId();
    const [params, setParams] = useQueryStates(dataCompareEntryParsers);
    const source = { connectionId: params.sourceConnection ?? '', database: params.sourceDatabase ?? '', table: params.sourceTable ?? '' };
    const target = { connectionId: params.targetConnection ?? '', database: params.targetDatabase ?? '', table: params.targetTable ?? '' };
    const query = useQuery({
        queryKey: ['data-compare', 'connections', organizationId],
        retry: false,
        queryFn: ({ signal }) => executeActionClient<{ connections: ConnectionListItem[] }>('connection.list', {}, { organizationId, signal }),
    });
    const connections = (query.data?.connections ?? [])
        .filter(({ connection }) => connection.type === 'mysql')
        .map(({ connection }) => ({ value: connection.id, label: connection.name }));
    const complete = [source, target].every(endpoint => endpoint.database && endpoint.table && connections.some(connection => connection.value === endpoint.connectionId));
    const sameTable = source.connectionId === target.connectionId && source.database === target.database && source.table === target.table;

    return (
        <div className="min-h-full bg-n8">
            <main className="mx-auto w-full max-w-6xl space-y-6 px-5 py-8 md:px-8">
                <header className="space-y-2">
                    <div className="flex items-center gap-2 text-sm text-muted-foreground">
                        <GitCompareArrows className="size-4" />
                        MySQL 8.0 · InnoDB
                    </div>
                    <h1 className="text-2xl font-semibold tracking-tight">{t('title')}</h1>
                    <p className="text-sm text-muted-foreground">{t('description')}</p>
                </header>
                {(query.isError || (query.isSuccess && !connections.length)) && (
                    <Alert>
                        <AlertDescription>{t(query.isError ? 'ReadFailed' : 'noConnections')}</AlertDescription>
                    </Alert>
                )}
                <div className="grid gap-4 md:grid-cols-2">
                    <ObjectPicker
                        side="source"
                        value={source}
                        connections={connections}
                        disabled={query.isPending}
                        onChange={value =>
                            void setParams({ sourceConnection: value.connectionId || null, sourceDatabase: value.database || null, sourceTable: value.table || null })
                        }
                    />
                    <ObjectPicker
                        side="target"
                        value={target}
                        connections={connections}
                        disabled={query.isPending}
                        onChange={value =>
                            void setParams({ targetConnection: value.connectionId || null, targetDatabase: value.database || null, targetTable: value.table || null })
                        }
                    />
                </div>
                {complete && sameTable && (
                    <Alert>
                        <AlertDescription>{t('SameTable')}</AlertDescription>
                    </Alert>
                )}
                {complete && !sameTable && <ComparisonRun key={JSON.stringify([organizationId, source, target])} source={source} target={target} organizationId={organizationId} />}
            </main>
        </div>
    );
}
