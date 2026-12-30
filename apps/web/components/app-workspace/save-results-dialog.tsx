'use client';

import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { CheckCircle2, LoaderCircle } from 'lucide-react';
import { resultFileSchema, resultType, type AppsClient, type ResultSet, type ResultType, type ResultFile } from '@getdory/app-protocol';
import type { ConnectionListItem } from '@dory/shared/types/connections';
import { includesSources } from '@dory/shared/types/source-scope';

import { useCurrentOrganizationAccess } from '@/app/(app)/[organization]/components/organization-context';
import { useConnections } from '@/app/(app)/[organization]/connections/hooks/use-connections';
import { executeActionClient } from '@/lib/actions/client';
import { HACKER_NEWS_CONNECTION_PATH, isDemoDuckDbConnectionPath } from '@/lib/demo/connection-path';
import { driverSupportsDataImport } from '@/lib/client/import-capabilities';
import { buildExplorerObjectPath } from '@/lib/explorer/build-path';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Checkbox } from '@/registry/new-york-v4/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/registry/new-york-v4/ui/dialog';
import { Input } from '@/registry/new-york-v4/ui/input';
import { Label } from '@/registry/new-york-v4/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/registry/new-york-v4/ui/select';

type Props = { result: ResultSet; apps: AppsClient; organization: string; sessionId: string; onClose: () => void };
type Destination = ResultFile['format'] | 'existing';

function supportsImport({ type, path, options }: ConnectionListItem['connection']) {
    if (!driverSupportsDataImport(type)) return false;
    if (type !== 'duckdb') return true;
    if (path === HACKER_NEWS_CONNECTION_PATH || isDemoDuckDbConnectionPath(path)) return false;
    try {
        const settings = JSON.parse(options || '{}');
        return settings?.instanceOptions?.access_mode?.toUpperCase() !== 'READ_ONLY';
    } catch {
        return false;
    }
}

function inferType(result: ResultSet, key: string): ResultType {
    const values = result.rows.map(row => row[key]).filter(value => value != null);
    if (!values.length) return 'string';
    if (values.every(value => typeof value === 'boolean')) return 'boolean';
    if (values.every(value => typeof value === 'number')) return values.every(Number.isSafeInteger) ? 'int64' : 'float64';
    return 'string';
}

export function SaveResultsDialog({ result, apps, sessionId, organization, onClose }: Props) {
    const t = useTranslations('AppSaveResults');
    const router = useRouter();
    const queryClient = useQueryClient();
    const access = useCurrentOrganizationAccess();
    const permissions = access.data?.permissions;
    const [choice, setChoice] = useState<Destination>();
    const format = choice ?? (permissions?.exports.run ? 'csv' : 'existing');
    const database = format === 'sqlite' || format === 'duckdb';
    const existing = format === 'existing';
    const connections = useConnections(undefined, existing && !!permissions?.imports.run);
    const targets = (connections.data ?? []).map(item => item.connection).filter(item => supportsImport(item) && includesSources(access.data?.sourceScope, [item.id], 'write'));
    const [connectionId, setConnectionId] = useState('');
    const [table, setTable] = useState(result.name);
    const [fields, setFields] = useState(() => result.columns.map(name => ({ name, type: inferType(result, name) })));
    const [add, setAdd] = useState(true);
    const [path, setPath] = useState('');
    const [name, setName] = useState('');
    const register = useMutation({
        mutationFn: ({ file, label }: { file: string; label: string }) =>
            executeActionClient<ConnectionListItem>(
                'connection.create',
                {
                    payload: {
                        connection: { type: format, engine: format, name: label, path: file, database: format === 'sqlite' ? 'main' : null, options: '{}' },
                        ssh: null,
                        tls: null,
                    },
                },
                { organizationId: access.data?.organizationId },
            ),
        onSuccess: () => queryClient.invalidateQueries({ queryKey: ['connections'] }),
    });
    const save = useMutation({
        mutationFn: async () => {
            if (existing) {
                const { prepareResultImport } = await import('@/app/(app)/[organization]/import/import-wizard.client');
                const url = await prepareResultImport(organization, connectionId, result);
                router.push(url);
                onClose();
                return;
            }
            const file = await apps.saveResultFile!(sessionId, {
                result,
                format,
                table: database ? table.trim() : result.name,
                fields: database ? fields.map(f => ({ ...f, name: f.name.trim() })) : [],
            });
            if (!file) return;
            setPath(file);
            if (database && add && permissions?.connection.create) {
                const label =
                    file
                        .split('/')
                        .pop()
                        ?.replace(/\.[^.]+$/, '') || result.name;
                setName(label);
                register.mutate({ file, label });
            }
        },
    });
    const reveal = useMutation({ mutationFn: async () => apps.revealResultFile?.(sessionId) });
    const busy = save.isPending || register.isPending;
    const allowed = !!permissions && !access.isError && (permissions.exports.run || permissions.imports.run);
    const hasTarget = targets.some(item => item.id === connectionId);
    const valid = existing
        ? permissions?.imports.run && hasTarget
        : permissions?.exports.run &&
          (!database || resultFileSchema.safeParse({ format, table: table.trim(), fields: fields.map(f => ({ ...f, name: f.name.trim() })), result }).success);
    const openTable = () => {
        if (!register.data) return;
        const catalog = path
            .split('/')
            .pop()
            ?.replace(/\.duckdb$/i, '');
        router.push(
            buildExplorerObjectPath(
                { organization, connectionId: register.data.connection.id },
                { database: format === 'duckdb' && catalog ? catalog : 'main', schema: format === 'duckdb' ? 'main' : undefined, objectKind: 'table', name: table.trim() },
            ),
        );
        onClose();
    };
    return (
        <Dialog
            open
            onOpenChange={open => {
                if (!open && !busy) onClose();
            }}
        >
            <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg" showCloseButton={!busy && (!path || !!register.data)} closeLabel={t('close')}>
                <DialogHeader>
                    <DialogTitle>{path ? t('saved') : t('title')}</DialogTitle>
                    <DialogDescription className="break-all">
                        {result.name} · {t('size', { rows: result.rows.length, columns: result.columns.length })}
                    </DialogDescription>
                </DialogHeader>
                {path ? (
                    <>
                        <div className="flex gap-2 rounded-md bg-muted p-3 text-sm">
                            <CheckCircle2 className="size-4 shrink-0" />
                            <span className="break-all select-text">{path}</span>
                        </div>
                        {register.isPending && <p role="status">{t('connecting')}</p>}
                        {register.isError && (
                            <>
                                <p role="alert" className="text-sm text-destructive">
                                    {t('connectionFailed')}
                                </p>
                                <Label htmlFor="result-name">{t('name')}</Label>
                                <div className="flex gap-2">
                                    <Input id="result-name" value={name} onChange={e => setName(e.target.value)} />
                                    <Button variant="outline" disabled={!name.trim()} onClick={() => register.mutate({ file: path, label: name.trim() })}>
                                        {t('retry')}
                                    </Button>
                                </div>
                            </>
                        )}
                        {reveal.isError && <p role="alert">{t('revealFailed')}</p>}
                        <DialogFooter>
                            {apps.revealResultFile && (
                                <Button variant="outline" onClick={() => reveal.mutate()}>
                                    {t('reveal')}
                                </Button>
                            )}
                            {register.data ? (
                                <Button onClick={openTable}>{t('open')}</Button>
                            ) : (
                                <Button disabled={busy} onClick={onClose}>
                                    {t('close')}
                                </Button>
                            )}
                        </DialogFooter>
                    </>
                ) : access.isPending ? (
                    <LoaderCircle className="size-4 animate-spin" role="status" />
                ) : !allowed ? (
                    <p role="alert">{t('denied')}</p>
                ) : (
                    <>
                        <fieldset className="grid min-w-0 gap-3" disabled={busy}>
                            <Label htmlFor="result-format">{t('target')}</Label>
                            <Select
                                disabled={busy}
                                value={format}
                                onValueChange={value => {
                                    if (value === null) return;
                                    setChoice(value as Destination);
                                    save.reset();
                                }}
                            >
                                <SelectTrigger id="result-format" className="w-full">
                                    <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                    {permissions.exports.run && (
                                        <>
                                            <SelectItem value="csv">{t('folder')} · CSV</SelectItem>
                                            <SelectItem value="json">{t('folder')} · JSON</SelectItem>
                                        </>
                                    )}
                                    {permissions.imports.run && <SelectItem value="existing">{t('existing')}</SelectItem>}
                                    {permissions.exports.run && (
                                        <>
                                            <SelectItem value="sqlite">{t('sqlite')}</SelectItem>
                                            <SelectItem value="duckdb">{t('duckdb')}</SelectItem>
                                        </>
                                    )}
                                </SelectContent>
                            </Select>
                            {existing && (
                                <>
                                    <Label htmlFor="result-source">{t('source')}</Label>
                                    <Select disabled={busy || !targets.length} value={hasTarget ? connectionId : null} onValueChange={value => value !== null && setConnectionId(value)}>
                                        <SelectTrigger className="w-full" id="result-source">
                                            <SelectValue placeholder={t('choose')} />
                                        </SelectTrigger>
                                        <SelectContent>
                                            {targets.map(item => (
                                                <SelectItem key={item.id} value={item.id}>
                                                    {item.name} · {item.type}
                                                </SelectItem>
                                            ))}
                                        </SelectContent>
                                    </Select>
                                    <p className="text-sm text-muted-foreground">
                                        {connections.isError ? t('failed') : connections.isPending ? t('loading') : targets.length ? t('wizard') : t('empty')}
                                    </p>
                                </>
                            )}
                            {database && (
                                <>
                                    <Label htmlFor="result-table">{t('table')}</Label>
                                    <Input id="result-table" maxLength={128} value={table} onChange={e => setTable(e.target.value)} />
                                    <div className="grid grid-cols-[minmax(0,1fr)_8rem] gap-2 text-sm">
                                        <span>{t('column')}</span>
                                        <span>{t('type')}</span>
                                    </div>
                                    <div className="grid max-h-52 gap-2 overflow-y-auto p-1 -m-1">
                                        {fields.map((field, i) => (
                                            <div key={result.columns[i]} className="grid grid-cols-[minmax(0,1fr)_8rem] gap-2">
                                                <Input
                                                    aria-label={t('column') + ' ' + result.columns[i]}
                                                    value={field.name}
                                                    maxLength={128}
                                                    onChange={e => setFields(fields.map((f, j) => (j === i ? { ...f, name: e.target.value } : f)))}
                                                />
                                                <Select
                                                    value={field.type}
                                                    disabled={busy}
                                                    onValueChange={value =>
                                                        value !== null && setFields(fields.map((f, j) => (i === j ? { ...f, type: resultType.parse(value) } : f)))
                                                    }
                                                >
                                                    <SelectTrigger aria-label={t('type') + ' ' + result.columns[i]} className="w-full">
                                                        <SelectValue />
                                                    </SelectTrigger>
                                                    <SelectContent>
                                                        {resultType.options.map(type => (
                                                            <SelectItem key={type} value={type}>
                                                                {t(type)}
                                                            </SelectItem>
                                                        ))}
                                                    </SelectContent>
                                                </Select>
                                            </div>
                                        ))}
                                    </div>
                                    {!valid && (
                                        <p role="alert" className="text-sm text-destructive">
                                            {t('invalid')}
                                        </p>
                                    )}
                                    {permissions.connection.create && (
                                        <Label className="flex items-center gap-2">
                                            <Checkbox checked={add} onCheckedChange={value => setAdd(value === true)} />
                                            {t('add')}
                                        </Label>
                                    )}
                                </>
                            )}
                            {!existing && <p className="text-sm text-muted-foreground">{t('newFile')}</p>}
                        </fieldset>
                        {save.error && (
                            <p role="alert" className="text-sm text-destructive">
                                {save.error.message === 'FILE_EXISTS' ? t('exists') : save.error.message === 'INVALID_RESULT_TYPE' ? t('conversion') : t('failed')}
                            </p>
                        )}
                        <DialogFooter>
                            <Button variant="outline" disabled={busy} onClick={onClose}>
                                {t('cancel')}
                            </Button>
                            <Button disabled={busy || !valid} onClick={() => save.mutate()}>
                                {busy && <LoaderCircle className="size-4 animate-spin" />}
                                {existing ? t('continue') : t('save')}
                            </Button>
                        </DialogFooter>
                    </>
                )}
            </DialogContent>
        </Dialog>
    );
}
