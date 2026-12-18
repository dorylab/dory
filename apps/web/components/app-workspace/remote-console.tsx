'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useAtomValue } from 'jotai';
import { useTranslations } from 'next-intl';
import { parseAsString, useQueryState } from 'nuqs';
import type { AppSession, RemoteSqlResult } from '@getdory/app-protocol';
import type { SqlTabPayload } from '@dory/shared/types/tabs';
import type { SQLEditorHandle } from '@/app/(app)/[organization]/[connectionId]/sql-console/components/sql-editor';
import { editorSelectionByTabAtom } from '@/app/(app)/[organization]/[connectionId]/sql-console/sql-console.store';
import { LocalSqlResult } from '@/components/sql-workspace/local-sql-result';
import { SqlQueryPane, SqlQueryToolbar } from '@/components/sql-workspace/sql-query-pane';
import { useAppError } from '@/lib/apps/client';
import { requestToken } from '@/lib/apps/frame';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/registry/new-york-v4/ui/select';
import { useDriverRequest, useExplorerRead } from './driver-query';

function Result({ result, storageKey }: { result: RemoteSqlResult; storageKey: string }) {
    const t = useTranslations('RemoteSqlConsole');
    const { columns, rows } = useMemo(() => {
        // SQL projections can have repeated names. The grid addresses cells by column name.
        const used = new Set<string>();
        const columns = result.columns.map(column => {
            let name = column.name;
            for (let suffix = 2; used.has(name); suffix++) name = column.name + ' (' + suffix + ')';
            used.add(name);
            return { ...column, name };
        });
        const rows = result.rows.map(row => ({ rowData: Object.fromEntries(columns.map(({ name }, index) => [name, row[index]])) }));
        return { columns, rows };
    }, [result]);
    return (
        <>
            <p role="status" className="border-b px-3 py-2 text-sm text-muted-foreground">
                {result.affectedRows !== undefined ? t('affected', { count: result.affectedRows }) : columns.length ? t('rows', { count: rows.length }) : t('completed')}
                {result.truncated && ' · ' + t('truncated')}
            </p>
            {columns.length > 0 && <LocalSqlResult rows={rows} columns={columns} storageKey={storageKey} />}
        </>
    );
}

export default function RemoteConsole({ session }: { session: AppSession }) {
    const t = useTranslations('RemoteSqlConsole');
    const toolbar = useTranslations('SqlConsole.Toolbar');
    const appError = useAppError();
    const [database, setDatabase] = useQueryState('database', parseAsString);
    const scoped = session.capabilities.includes('catalog.databases');
    const catalog = useExplorerRead(session.sessionId, { method: 'listDatabases', params: {} }, scoped);
    const [tab, setTab] = useState<SqlTabPayload>(() => ({
        tabId: requestToken(),
        userId: session.sessionId,
        connectionId: session.connection.id,
        tabType: 'sql',
        content: 'SELECT 1',
    }));
    const selection = useAtomValue(editorSelectionByTabAtom)[tab.tabId];
    const editor = useRef<SQLEditorHandle>(null);
    const active = useRef<AbortController | null>(null);
    useEffect(() => () => active.current?.abort(), []);
    const request = useDriverRequest(session.sessionId);
    const queryClient = useQueryClient();
    const query = useMutation({
        retry: false,
        networkMode: 'always',
        mutationFn: async ({ sql, signal }: { sql: string; signal: AbortSignal }) =>
            (await request({ method: 'executeSql', params: { database: database ?? undefined, sql, limit: 1000 } }, signal)) as RemoteSqlResult,
        onSettled: () => {
            active.current = null;
        },
        onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['plugin-explorer', session.sessionId] }),
    });
    const selected = selection && selection.end > selection.start;
    const run = () => {
        if (active.current) return;
        const content = editor.current?.getValue(tab.tabId) ?? tab.content;
        const sql = (selected ? content.slice(selection.start, selection.end) : content).trim();
        if (!sql) return;
        const controller = new AbortController();
        active.current = controller;
        query.mutate({ sql, signal: controller.signal });
    };
    return (
        <SqlQueryPane
            toolbar={
                <SqlQueryToolbar
                    runLabel={toolbar(selected ? 'RunSelected' : 'Run')}
                    cancelLabel={toolbar('Stop')}
                    running={query.isPending}
                    onRun={run}
                    onCancel={() => active.current?.abort()}
                    actions={
                        scoped && (
                            <>
                                <Select disabled={query.isPending} value={database ?? ''} onValueChange={value => void setDatabase(value)}>
                                    <SelectTrigger className="w-auto min-w-36" aria-label={t('database')}>
                                        <SelectValue placeholder={t('defaultDatabase')} />
                                    </SelectTrigger>
                                    <SelectContent>
                                        {catalog.data?.map(item => (
                                            <SelectItem key={item.database} value={item.database}>
                                                {item.database}
                                            </SelectItem>
                                        ))}
                                    </SelectContent>
                                </Select>
                                {catalog.isError && (
                                    <span role="alert" className="flex items-center gap-2 text-sm text-destructive">
                                        {appError(catalog.error)}
                                        <Button variant="outline" size="sm" disabled={catalog.isFetching} onClick={() => void catalog.refetch()}>
                                            {t('reloadDatabases')}
                                        </Button>
                                    </span>
                                )}
                            </>
                        )
                    }
                />
            }
            editor={{
                editorHandle: editor,
                tabs: [tab],
                activeTab: tab,
                workspaceActive: true,
                sourceContext: { database: database ?? undefined },
                onRunQuery: run,
                updateTab: (_id, changes) => {
                    const content = 'content' in changes ? changes.content : undefined;
                    if (typeof content === 'string') setTab(current => ({ ...current, content }));
                },
            }}
            results={
                query.isError ? (
                    <p role="alert" className="p-3 text-sm text-destructive">
                        {appError(query.error)}
                    </p>
                ) : query.data ? (
                    <Result result={query.data} storageKey={tab.tabId} />
                ) : null
            }
        />
    );
}
