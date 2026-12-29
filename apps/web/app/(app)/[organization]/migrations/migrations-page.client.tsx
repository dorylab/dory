'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useQueryStates } from 'nuqs';
import { toast } from 'sonner';
import { ArrowRightLeft, Loader2 } from 'lucide-react';
import { cn } from '@dory/web-utils';

import { migrationDialect } from '@/lib/migration/dialect';
import { executeActionClient } from '@/lib/actions/client';
import { serializeDataCompareEntry } from '@/lib/data-compare/entry-query';
import { Button, buttonVariants } from '@/registry/new-york-v4/ui/button';
import { Input } from '@/registry/new-york-v4/ui/input';
import { Label } from '@/registry/new-york-v4/ui/label';
import { Checkbox } from '@/registry/new-york-v4/ui/checkbox';
import { Alert, AlertDescription, AlertTitle } from '@/registry/new-york-v4/ui/alert';
import { Badge } from '@/registry/new-york-v4/ui/badge';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/registry/new-york-v4/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/registry/new-york-v4/ui/table';
import { useDatabases } from '@/hooks/use-databases';
import { useTables } from '@/hooks/use-tables';

import { useOrganizationId } from '../components/organization-context';
import { useConnections } from '../connections/hooks/use-connections';
import { toolSourceParams } from '../connections/tool-source';

type MigrationScope = 'instance' | 'database' | 'table';
type ScopeRow = { sourceDatabase: string; targetDatabase: string; table: string; status: 'success' | 'failed'; rowsMigrated: number; error: string | null };
type MigrationResult = {
    success: boolean;
    scope: MigrationScope;
    databasesProcessed: number;
    tablesProcessed: number;
    tablesSucceeded: number;
    tablesFailed: number;
    rowsMigrated: number;
    tableResults: ScopeRow[];
    durationMs: number;
    error: string | null;
};

export function MigrationPage() {
    const [{ sourceConnectionId }] = useQueryStates(toolSourceParams);
    return <MigrationForm key={sourceConnectionId} sourceId={sourceConnectionId} />;
}

function MigrationForm({ sourceId }: { sourceId: string | null }) {
    const { organization } = useParams<{ organization: string }>();
    const t = useTranslations('DatabaseMigration');
    const connectionsT = useTranslations('Connections');
    const [selectedSource, setSelectedSource] = useState<string | null>(null);
    const [selectedTarget, setSelectedTarget] = useState('');
    const [scope, setScope] = useState<MigrationScope>('database');
    const [sourceDatabase, setSourceDatabase] = useState('');
    const [targetDatabase, setTargetDatabase] = useState('');
    const [selectedDatabases, setSelectedDatabases] = useState<string[]>([]);
    const [selectedTables, setSelectedTables] = useState<string[]>([]);
    const [includeSchema, setIncludeSchema] = useState(true);
    const [includeData, setIncludeData] = useState(true);
    const [dropExisting, setDropExisting] = useState(false);
    const [batchSize, setBatchSize] = useState(1000);
    const [running, setRunning] = useState(false);
    const [result, setResult] = useState<(MigrationResult & { sourceConnectionId: string; targetConnectionId: string }) | null>(null);
    const compareText = useTranslations('DataCompare');

    const organizationId = useOrganizationId();
    const connectionsQuery = useConnections(organizationId);
    const sourceOptions = useMemo(
        () => (connectionsQuery.data ?? []).map(({ connection }) => ({ ...connection, dialect: migrationDialect(connection.type) })).filter(item => item.dialect),
        [connectionsQuery.data],
    );
    const source = sourceOptions.find(item => item.id === (selectedSource ?? sourceId));
    const sourceConnectionId = source?.id ?? '';
    const targetOptions = sourceOptions.filter(item => !source || (item.id !== source.id && item.dialect === source.dialect));
    const targetConnectionId = targetOptions.find(item => item.id === selectedTarget)?.id ?? '';
    const sourceDatabases = useDatabases(sourceConnectionId || undefined);
    const targetDatabases = useDatabases(targetConnectionId || undefined);
    const tables = useTables(sourceDatabase, sourceConnectionId || undefined);

    const sourceReady = Boolean(sourceConnectionId);
    const targetReady = Boolean(targetConnectionId);

    const toggleDatabase = (name: string) => {
        setSelectedDatabases(prev => (prev.includes(name) ? prev.filter(item => item !== name) : [...prev, name]));
    };
    const toggleTable = (name: string) => {
        setSelectedTables(prev => (prev.includes(name) ? prev.filter(item => item !== name) : [...prev, name]));
    };

    const validate = (): string | null => {
        if (!sourceConnectionId || !targetConnectionId) return t('SelectConnection');
        if (scope !== 'instance' && !sourceDatabase) return t('SourceDatabase');
        if (scope === 'table' && selectedTables.length === 0) return t('Tables');
        if (!targetDatabase && scope !== 'instance') return t('TargetDatabase');
        return null;
    };

    const run = async () => {
        const error = validate();
        if (error) {
            toast.error(error);
            return;
        }
        setRunning(true);
        setResult(null);
        try {
            const input = {
                source: { connectionId: sourceConnectionId, database: scope === 'instance' ? undefined : sourceDatabase },
                target: { connectionId: targetConnectionId, database: scope === 'instance' ? undefined : targetDatabase },
                scope,
                databases: scope === 'instance' && selectedDatabases.length ? selectedDatabases : undefined,
                tables: scope === 'table' ? selectedTables : undefined,
                includeSchema,
                includeData,
                dropExisting,
                batchSize,
            };
            const output = await executeActionClient<MigrationResult>('migration.execute', input, { organizationId });
            setResult({ ...output, sourceConnectionId, targetConnectionId });
            if (output.success) toast.success(t('Success'));
            else if (output.tablesSucceeded > 0) toast.warning(t('PartialFailure'));
            else toast.error(output.error ?? t('Failed'));
        } catch (err) {
            toast.error(err instanceof Error ? err.message : t('Failed'));
        } finally {
            setRunning(false);
        }
    };

    return (
        <div className="bg-n8 h-screen overflow-auto">
            <div className="container mx-auto max-w-5xl px-8 pt-8 pb-16">
                <div className="mb-8">
                    <div className="mb-2 flex items-center gap-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
                        <ArrowRightLeft className="h-4 w-4" />
                        {t('Eyebrow')}
                    </div>
                    <h1 className="text-2xl font-semibold tracking-tight">{t('Title')}</h1>
                    <p className="mt-1 text-sm text-muted-foreground">{t('Description')}</p>
                </div>

                {(sourceId || selectedSource) && !source && !connectionsQuery.isPending && (
                    <p role="alert" className="mb-4 text-sm text-destructive">{connectionsT('SourceUnavailable')}</p>
                )}
                {connectionsQuery.isSuccess && (sourceOptions.length < 2 || !targetOptions.length) && (
                    <Alert className="mb-6">
                        <AlertTitle>{t('Title')}</AlertTitle>
                        <AlertDescription>{source ? connectionsT('NoMigrationTarget') : t('NeedConnections')}</AlertDescription>
                    </Alert>
                )}

                <div className="space-y-6">
                    <section className="grid grid-cols-1 gap-4 rounded-xl border bg-card p-5 md:grid-cols-2">
                        <div className="space-y-2">
                            <Label>{t('SourceConnection')}</Label>
                            <Select
                                value={sourceConnectionId}
                                onValueChange={value => {
                                    if (value === null) return;
                                    setSelectedSource(value);
                                    setSourceDatabase('');
                                    setSelectedDatabases([]);
                                    setSelectedTables([]);
                                    const next = sourceOptions.find(item => item.id === value);
                                    if (!sourceOptions.some(item => item.id === selectedTarget && item.id !== value && item.dialect === next?.dialect)) {
                                        setSelectedTarget('');
                                        setTargetDatabase('');
                                    }
                                    setResult(null);
                                }}
                            >
                                <SelectTrigger data-testid="migration-source" className="w-full"><SelectValue placeholder={t('SelectConnection')} /></SelectTrigger>
                                <SelectContent>
                                    {sourceOptions.map(item => <SelectItem key={item.id} value={item.id}>{item.name}</SelectItem>)}
                                </SelectContent>
                            </Select>
                        </div>
                        <div className="space-y-2">
                            <Label>{t('TargetConnection')}</Label>
                            <Select
                                disabled={!targetOptions.length}
                                value={targetConnectionId}
                                onValueChange={value => {
                                    if (value === null) return;
                                    setSelectedTarget(value);
                                    setTargetDatabase('');
                                    setResult(null);
                                }}
                            >
                                <SelectTrigger data-testid="migration-target" className="w-full">
                                    <SelectValue placeholder={t('SelectConnection')} />
                                </SelectTrigger>
                                <SelectContent>
                                    {targetOptions.map(item => <SelectItem key={item.id} value={item.id}>{item.name}</SelectItem>)}
                                </SelectContent>
                            </Select>
                        </div>
                    </section>

                    <section className="space-y-4 rounded-xl border bg-card p-5">
                        <div className="space-y-2">
                            <Label>{t('Scope')}</Label>
                            <Select
                                value={scope}
                                onValueChange={value => {
                                    if (value === null) return;
                                    setScope(value as MigrationScope);
                                    setResult(null);
                                }}
                            >
                                <SelectTrigger className="w-full md:w-80">
                                    <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                    <SelectItem value="instance">{t('ScopeInstance')}</SelectItem>
                                    <SelectItem value="database">{t('ScopeDatabase')}</SelectItem>
                                    <SelectItem value="table">{t('ScopeTable')}</SelectItem>
                                </SelectContent>
                            </Select>
                        </div>

                        {scope === 'instance' && (
                            <div className="space-y-2">
                                <Label>{t('Databases')}</Label>
                                <p className="text-xs text-muted-foreground">{t('ScopeInstance')}</p>
                                <div className="grid grid-cols-2 gap-2 md:grid-cols-3">
                                    {sourceDatabases.databases.map(db => (
                                        <label key={db.value} className="flex cursor-pointer items-center gap-2 rounded-md border px-3 py-2 text-sm">
                                            <Checkbox checked={selectedDatabases.includes(db.value)} onCheckedChange={() => toggleDatabase(db.value)} />
                                            <span className="truncate">{db.label}</span>
                                        </label>
                                    ))}
                                </div>
                                {sourceReady && sourceDatabases.loading && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />}
                            </div>
                        )}

                        {scope !== 'instance' && (
                            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                                <div className="space-y-2">
                                    <Label>{t('SourceDatabase')}</Label>
                                    <Select
                                        value={sourceDatabase}
                                        onValueChange={value => {
                                            if (value === null) return;
                                            setSourceDatabase(value);
                                            setSelectedTables([]);
                                            setResult(null);
                                        }}
                                        disabled={!sourceReady}
                                    >
                                        <SelectTrigger className="w-full">
                                            <SelectValue placeholder={sourceReady ? t('SelectConnection') : t('SelectDatabaseFirst')} />
                                        </SelectTrigger>
                                        <SelectContent>
                                            {sourceDatabases.databases.map(db => <SelectItem key={db.value} value={db.value}>{db.label}</SelectItem>)}
                                        </SelectContent>
                                    </Select>
                                </div>
                                <div className="space-y-2">
                                    <Label>{t('TargetDatabase')}</Label>
                                    <Select
                                        value={targetDatabase}
                                        onValueChange={value => {
                                            if (value === null) return;
                                            setTargetDatabase(value);
                                            setResult(null);
                                        }}
                                        disabled={!targetReady}
                                    >
                                        <SelectTrigger className="w-full">
                                            <SelectValue placeholder={targetReady ? t('SelectConnection') : t('SelectConnection')} />
                                        </SelectTrigger>
                                        <SelectContent>
                                            {targetDatabases.databases.map(db => <SelectItem key={db.value} value={db.value}>{db.label}</SelectItem>)}
                                        </SelectContent>
                                    </Select>
                                </div>
                            </div>
                        )}

                        {scope === 'table' && (
                            <div className="space-y-2">
                                <Label>{t('Tables')}</Label>
                                {sourceDatabase ? (
                                    <div className="grid grid-cols-2 gap-2 md:grid-cols-3">
                                        {tables.tables.map(table => {
                                            const name = table.value ?? table.name ?? table.label ?? '';
                                            if (!name) return null;
                                            return (
                                                <label key={name} className="flex cursor-pointer items-center gap-2 rounded-md border px-3 py-2 text-sm">
                                                    <Checkbox checked={selectedTables.includes(name)} onCheckedChange={() => toggleTable(name)} />
                                                    <span className="truncate">{table.label ?? name}</span>
                                                </label>
                                            );
                                        })}
                                    </div>
                                ) : (
                                    <p className="text-sm text-muted-foreground">{t('SelectDatabaseFirst')}</p>
                                )}
                            </div>
                        )}
                    </section>

                    <section className="space-y-4 rounded-xl border bg-card p-5">
                        <Label className="text-sm font-semibold">{t('Options')}</Label>
                        <div className="flex flex-wrap items-center gap-6">
                            <label className="flex cursor-pointer items-center gap-2 text-sm">
                                <Checkbox checked={includeSchema} onCheckedChange={value => setIncludeSchema(Boolean(value))} />
                                {t('IncludeSchema')}
                            </label>
                            <label className="flex cursor-pointer items-center gap-2 text-sm">
                                <Checkbox checked={includeData} onCheckedChange={value => setIncludeData(Boolean(value))} />
                                {t('IncludeData')}
                            </label>
                            <label className="flex cursor-pointer items-center gap-2 text-sm">
                                <Checkbox checked={dropExisting} onCheckedChange={value => setDropExisting(Boolean(value))} />
                                {t('DropExisting')}
                            </label>
                        </div>
                        <div className="flex items-center gap-3">
                            <Label htmlFor="batch-size" className="text-sm">{t('BatchSize')}</Label>
                            <Input
                                id="batch-size"
                                type="number"
                                min={1}
                                max={10000}
                                value={batchSize}
                                onChange={event => setBatchSize(Math.min(10000, Math.max(1, Number(event.target.value) || 1)))}
                                className="w-32"
                            />
                        </div>
                    </section>

                    <div className="flex justify-end">
                        <Button onClick={run} disabled={running || !sourceReady || !targetReady}>
                            {running && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                            {running ? t('Running') : t('Start')}
                        </Button>
                    </div>

                    {result && (
                        <section className="space-y-4 rounded-xl border bg-card p-5">
                            <div className="flex items-center gap-2">
                                <h2 className="text-base font-semibold">{t('Summary')}</h2>
                                <Badge variant={result.success ? 'default' : 'destructive'}>
                                    {result.success ? t('Success') : t('Failed')}
                                </Badge>
                            </div>
                            {result.error && (
                                <Alert variant="destructive">
                                    <AlertDescription>{result.error}</AlertDescription>
                                </Alert>
                            )}
                            <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
                                <Stat label={t('DatabasesProcessed')} value={result.databasesProcessed} />
                                <Stat label={t('TablesProcessed')} value={result.tablesProcessed} />
                                <Stat label={t('RowsMigrated')} value={result.rowsMigrated} />
                                <Stat label={t('Duration')} value={`${(result.durationMs / 1000).toFixed(1)}s`} />
                            </div>
                            {result.tableResults.length > 0 ? (
                                <div className="overflow-auto rounded-md border">
                                    <Table>
                                        <TableHeader>
                                            <TableRow>
                                                <TableHead>{t('Table')}</TableHead>
                                                <TableHead>{t('SourceDatabase')}</TableHead>
                                                <TableHead>{t('TargetDatabase')}</TableHead>
                                                <TableHead>{t('Status')}</TableHead>
                                                <TableHead className="text-right">{t('Rows')}</TableHead>
                                                <TableHead>{t('Error')}</TableHead>
                                                <TableHead>{compareText('verify')}</TableHead>
                                            </TableRow>
                                        </TableHeader>
                                        <TableBody>
                                            {result.tableResults.map((row, index) => (
                                                <TableRow key={`${row.sourceDatabase}.${row.table}.${index}`}>
                                                    <TableCell className="font-medium">{row.table}</TableCell>
                                                    <TableCell>{row.sourceDatabase}</TableCell>
                                                    <TableCell>{row.targetDatabase}</TableCell>
                                                    <TableCell>
                                                        <Badge variant={row.status === 'success' ? 'default' : 'destructive'}>{row.status}</Badge>
                                                    </TableCell>
                                                    <TableCell className="text-right">{row.rowsMigrated}</TableCell>
                                                    <TableCell className={cn('max-w-[240px] truncate text-xs text-muted-foreground')}>{row.error ?? ''}</TableCell>
                                                    <TableCell>
                                                        {row.status === 'success' && (
                                                            <Link
                                                                prefetch={false}
                                                                href={serializeDataCompareEntry(`/${organization}/data-compare`, {
                                                                    sourceConnection: result.sourceConnectionId,
                                                                    sourceDatabase: row.sourceDatabase,
                                                                    sourceTable: row.table,
                                                                    targetConnection: result.targetConnectionId,
                                                                    targetDatabase: row.targetDatabase,
                                                                    targetTable: row.table,
                                                                })}
                                                                className={buttonVariants({ variant: 'outline', size: 'sm' })}
                                                            >
                                                                {compareText('verify')}
                                                            </Link>
                                                        )}
                                                    </TableCell>
                                                </TableRow>
                                            ))}
                                        </TableBody>
                                    </Table>
                                </div>
                            ) : (
                                <p className="text-sm text-muted-foreground">{t('NoResults')}</p>
                            )}
                        </section>
                    )}
                </div>
            </div>
        </div>
    );
}

function Stat({ label, value }: { label: string; value: string | number }) {
    return (
        <div className="rounded-lg border bg-muted/40 p-3">
            <div className="text-xs text-muted-foreground">{label}</div>
            <div className="mt-1 text-xl font-semibold">{value}</div>
        </div>
    );
}
