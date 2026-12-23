'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CircleHelp, ShieldCheck, ShieldAlert, LockKeyhole } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { isDesktopRuntime } from '@dory/shared/runtime';
import type { WorkActionApproval, WorkWriteBatch, WorkWriteChoice, WorkWriteMode, WorkWritePolicy, WorkWriteState } from '@dory/shared/types/work-write';
import type { AnalysisScope } from '@dory/shared/types/work-document';
import { useOrganizationId, useCurrentOrganizationAccess } from '@/app/(app)/[organization]/components/organization-context';
import { Button } from '@/registry/new-york-v4/ui/button';
import { buildExplorerDatabasePath, buildExplorerObjectPath } from '@/lib/explorer/build-path';
import { Popover, PopoverContent, PopoverTrigger } from '@/registry/new-york-v4/ui/popover';
import { Select, SelectContent, SelectItem, SelectTrigger } from '@/registry/new-york-v4/ui/select';
import { Switch } from '@/registry/new-york-v4/ui/switch';

async function request<T>(path: string, organizationId: string, method: string, body?: unknown): Promise<T> {
    const response = await fetch(path, {
        method,
        headers: { 'Content-Type': 'application/json', 'x-dory-organization-id': organizationId },
        body: JSON.stringify(body),
        cache: 'no-store',
    });
    if (!response.ok) throw new Error('Work permissions unavailable.');
    return response.json();
}

export function WorkWriteSettings() {
    const organizationId = useOrganizationId();
    const t = useTranslations('WorkWrites');
    const client = useQueryClient();
    const path = '/api/organization/ai-providers/write-policy';
    const queryKey = ['work-write-policy', organizationId];
    const policy = useQuery({ queryKey, queryFn: () => request<WorkWritePolicy>(path, organizationId, 'GET'), retry: false });
    const save = useMutation({
        mutationFn: (next: WorkWritePolicy) => request<WorkWritePolicy>(path, organizationId, 'PATCH', { organizationId, ...next }),
        onSuccess: data => {
            client.setQueryData(queryKey, data);
            void client.invalidateQueries({ queryKey: ['work-writes', organizationId] });
        },
    });
    const writable = policy.data?.writable === true;
    return (
        <section className="space-y-4 rounded-lg border bg-card p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0 flex-1 basis-56">
                    <h3 className="font-semibold">{t('settings')}</h3>
                    <p className="mt-1 text-sm text-muted-foreground">{t('settingsHint')}</p>
                </div>
                <Select
                    disabled={!policy.data || save.isPending}
                    value={writable ? 'write' : 'read'}
                    onValueChange={v => save.mutate({ writable: v === 'write', allowFull: false })}
                >
                    <SelectTrigger className="min-w-32" aria-label={t('settings')}>
                        {writable ? t('write') : t('read')}
                    </SelectTrigger>
                    <SelectContent>
                        {(['read', 'write'] as const).map(v => (
                            <SelectItem key={v} value={v}>
                                {t(v)}
                            </SelectItem>
                        ))}
                    </SelectContent>
                </Select>
            </div>
            {writable && (
                <label className="flex items-center justify-between gap-4 border-t pt-4 text-sm">
                    <span>
                        {t('allowFull')}
                        <span className="mt-1 block text-muted-foreground">{t('fullHint')}</span>
                    </span>
                    <Switch checked={policy.data?.allowFull === true} disabled={save.isPending} onCheckedChange={allowFull => save.mutate({ writable: true, allowFull })} />
                </label>
            )}
            {(policy.isError || save.isError) && (
                <p role="alert" className="text-sm text-destructive">
                    {t('error')}
                </p>
            )}
        </section>
    );
}

type Action = { action: 'mode'; choice: WorkWriteChoice; revision?: string } | { action: 'decide' | 'decideAction'; id: string; approve: boolean };

export function useWorkWrites(chatId: string | null, scope: AnalysisScope, busy: boolean) {
    const t = useTranslations('WorkWrites');
    const organizationId = useOrganizationId();
    const viewer = useCurrentOrganizationAccess();
    const { organization } = useParams<{ organization: string }>();
    const client = useQueryClient();
    const sessionId = chatId ?? '';
    const key = JSON.stringify([
        organizationId,
        viewer.data?.userId,
        sessionId,
        scope.connectionMode,
        scope.connectionIds,
        scope.databasesByConnection,
        scope.projectId,
        scope.projectRevision,
    ]);
    const [draft, setDraft] = useState<{ key: string; choice: WorkWriteChoice }>();
    const queryKey = ['work-writes', organizationId, key];
    const send = (action: Action | { action: 'status'; scope: AnalysisScope }) =>
        request<WorkWriteState>('/api/chat/work-writes', organizationId, 'POST', { sessionId, ...action });
    const query = useQuery({
        queryKey,
        queryFn: () => send({ action: 'status', scope }),
        retry: false,
        enabled: !!viewer.data?.permissions.work.write,
        refetchInterval: q => {
            const items = [...(q.state.data?.batches ?? []), ...(q.state.data?.actions ?? [])];
            if (busy || items.some(b => b.status === 'running')) return 2500;
            return items.some(b => b.status === 'pending') ? 15000 : false;
        },
        gcTime: 0,
    });
    const invalidate = query.refetch;
    useEffect(() => {
        if (!busy && viewer.data?.permissions.work.write) void invalidate();
    }, [busy, invalidate, viewer.data?.permissions.work.write]);
    const mutation = useMutation({
        mutationFn: (action: Action) => send(action),
        retry: false,
        onSuccess: (data, action) => {
            client.setQueryData(queryKey, data);
            if (action.action === 'decideAction' && action.approve && data.actions?.some(item => item.id === action.id && item.actionId.startsWith('connection.'))) {
                void client.invalidateQueries({ queryKey: ['connections'] });
                void client.invalidateQueries({ queryKey: ['workspace-connections', organizationId] });
            }
        },
        onSettled: () => client.invalidateQueries({ queryKey: ['work-writes', organizationId] }),
    });
    const state = query.isError ? undefined : query.data;
    const chosen = !state?.saved && draft?.key === key && draft.choice.policyRevision === state?.policyRevision ? draft.choice : undefined;
    const expanded = chosen?.mode === 'full' && (!state?.allowFull || state.targets?.some(id => !chosen.targets?.includes(id)));
    const mode = state?.writable ? (expanded ? 'ask' : (chosen?.mode ?? state.mode)) : 'read';
    const choice: WorkWriteChoice = { mode, targets: mode === 'full' ? (chosen?.targets ?? state?.targets) : undefined, policyRevision: state?.policyRevision };
    const choose = (mode: WorkWriteMode) => {
        const next = { mode, targets: mode === 'full' ? state?.targets : undefined, policyRevision: state?.policyRevision };
        if (state?.saved) mutation.mutate({ action: 'mode', choice: next, revision: state.revision });
        else setDraft({ key, choice: next });
    };
    const Icon = mode === 'full' ? ShieldAlert : mode === 'ask' ? ShieldCheck : LockKeyhole;
    const restriction = !viewer.data?.permissions.work.write && viewer.isSuccess ? 'member' : state?.restricted;
    const hint = query.isError ? t('error') : restriction ? t(restriction) : t(mode + 'Hint');
    const selector = (
        <span title={hint} className="inline-flex min-w-0 items-center">
            <Select value={mode} disabled={busy || !state?.writable || mutation.isPending} onValueChange={v => choose(v as WorkWriteMode)}>
                <SelectTrigger
                    size="sm"
                    aria-label={t('mode') + ' · ' + hint}
                    className={'max-w-full rounded-full border-0 bg-muted shadow-none ' + (mode === 'full' ? 'text-destructive' : 'text-muted-foreground')}
                >
                    <Icon className="size-4 shrink-0" />
                    <span className="truncate">{t(mode)}</span>
                </SelectTrigger>
                <SelectContent side="top" align="start" className="max-w-[min(22rem,90vw)]">
                    {(['read', 'ask', 'full'] as const).map(value => (
                        <SelectItem key={value} value={value} disabled={value === 'full' && !state?.allowFull}>
                            <span className={value === 'full' ? 'text-destructive' : ''}>{t(value)}</span>
                            <span className="block text-xs whitespace-normal text-muted-foreground">{t(value === 'full' && !state?.allowFull ? 'blocked' : value + 'Hint')}</span>
                        </SelectItem>
                    ))}
                </SelectContent>
            </Select>
            {restriction && restriction !== 'expanded' && (
                <Popover>
                    <PopoverTrigger asChild>
                        <Button type="button" variant="ghost" size="sm" className="gap-1 rounded-full px-2 text-xs text-muted-foreground" aria-label={t('why') + ' · ' + hint}>
                            <CircleHelp className="size-3.5" />
                            <span className="hidden sm:inline">{t('why')}</span>
                        </Button>
                    </PopoverTrigger>
                    <PopoverContent align="start" side="top" className="max-w-[85vw] space-y-2 text-sm">
                        <p>{hint}</p>
                        <p className="text-muted-foreground">{t('workspaceActions')}</p>
                        {restriction === 'workspace' && viewer.data?.permissions.aiSettings.manage && (
                            <Link prefetch={false} href={'/' + encodeURIComponent(organization) + '/settings/ai'} className="inline-flex font-medium underline underline-offset-4">
                                {t('settings')}
                            </Link>
                        )}
                    </PopoverContent>
                </Popover>
            )}
        </span>
    );
    const cards = (
        <div aria-live="polite">
            {(mutation.isError || query.isError || expanded || state?.restricted === 'expanded') && (
                <p className="px-3 pt-2 text-xs text-destructive">{mutation.isError || query.isError ? t('error') : t('expanded')}</p>
            )}
            {state && (state.actions?.length || state.batches.length) ? (
                <div className="m-2 max-h-[min(36vh,22rem)] space-y-2 overflow-auto">
                    {state.actions?.map(item => (
                        <ActionCard
                            key={item.id}
                            item={item}
                            disabled={busy || mutation.isPending}
                            decide={approve => mutation.mutate({ action: 'decideAction', id: item.id, approve })}
                        />
                    ))}
                    {state.batches.map(batch => (
                        <BatchCard key={batch.id} batch={batch} disabled={mutation.isPending} decide={approve => mutation.mutate({ action: 'decide', id: batch.id, approve })} />
                    ))}
                </div>
            ) : null}
        </div>
    );
    return { cards, selector, choice, pending: mutation.isPending };
}

function ActionCard({ item, disabled, decide }: { item: WorkActionApproval; disabled: boolean; decide: (approve: boolean) => void }) {
    const t = useTranslations('WorkWrites');
    const { organization } = useParams<{ organization: string }>();
    const { input, result, actionId, status, reason } = item;
    const sqlite = actionId === 'connection.createLocalSample';
    const table = typeof input?.table === 'string' ? input.table : input?.count ? 'samples' : null;
    const target = result && { organization, connectionId: result.connectionId };
    return (
        <section className="space-y-2 rounded-xl border bg-background px-3 py-2 text-sm [overflow-wrap:anywhere]" data-testid="work-action-approval">
            <div className="font-medium">
                {t(status)} · {sqlite ? t('newSqlite') : actionId}
            </div>
            {status === 'pending' && input && (
                <>
                    {sqlite ? (
                        <div>
                            <p>{t(isDesktopRuntime() ? 'sqliteDesktop' : 'sqliteServer', { name: String(input.name) })}</p>
                            {table && <p>{t('sqliteRows', { table, count: Number(input.count ?? 0) })}</p>}
                        </div>
                    ) : (
                        <pre dir="ltr" className="max-h-48 overflow-auto rounded-md bg-muted p-2 text-xs whitespace-pre-wrap break-all">
                            {JSON.stringify(input, null, 2)}
                        </pre>
                    )}
                    <p className="text-xs text-muted-foreground">{t('actionExpiry')}</p>
                    <div className="flex flex-wrap justify-end gap-2">
                        <Button type="button" data-testid="reject-work-action" size="sm" variant="outline" disabled={disabled} onClick={() => decide(false)}>
                            {t('reject')}
                        </Button>
                        <Button type="button" data-testid="approve-work-action" size="sm" disabled={disabled} onClick={() => decide(true)}>
                            {t('approve', { count: 1 })}
                        </Button>
                    </div>
                </>
            )}
            {reason && <p className="text-xs text-destructive">{t('reasons.' + reason)}</p>}
            {result && target && (
                <p>
                    <Link
                        prefetch={false}
                        href={
                            result.table
                                ? buildExplorerObjectPath(target, { database: result.database, objectKind: 'table', name: result.table })
                                : buildExplorerDatabasePath(target, result.database)
                        }
                        className="font-medium underline underline-offset-4"
                    >
                        {result.name} / {result.database}
                        {result.table && ' / ' + result.table}
                    </Link>
                    {result.table && <> · {t('verifiedRows', { count: result.rowCount })}</>}
                </p>
            )}
        </section>
    );
}

function BatchCard({ batch, disabled, decide }: { batch: WorkWriteBatch; disabled: boolean; decide: (approve: boolean) => void }) {
    const t = useTranslations('WorkWrites');
    const pending = batch.status === 'pending';
    const affected = batch.steps.length === 1 && batch.status === 'success' ? batch.steps[0].affected : undefined;
    const title = (
        <span className="font-medium [overflow-wrap:anywhere]">
            {t(batch.status)} · {batch.connection} / {batch.database}
            {affected !== undefined && <> · {t('affected', { count: affected })}</>}
        </span>
    );
    const steps = batch.steps.map((step, i) => (
        <details key={i} className="border-t py-2">
            <summary className="cursor-pointer [overflow-wrap:anywhere]">
                {i + 1}. {t('operations.' + step.kind)} {step.table}
                <span className="ml-2 text-muted-foreground">
                    {step.status
                        ? t(step.status === 'running' && batch.status === 'unknown' ? 'unknown' : step.status)
                        : pending
                          ? step.estimate == null
                              ? t('estimateUnknown')
                              : t('estimate', { count: step.estimate })
                          : t(batch.status === 'running' ? 'queued' : 'skipped')}
                </span>
                {step.affected !== undefined && <span> · {t('affected', { count: step.affected })}</span>}
                {step.status === 'success' && step.affected === undefined && ['insert', 'update', 'delete'].includes(step.kind) && <span> · {t('estimateUnknown')}</span>}
                {!!step.warnings && <span className="text-destructive"> · {t('warnings', { count: step.warnings })}</span>}
                {step.reason && <span className="text-destructive"> · {t('reasons.' + step.reason)}</span>}
            </summary>
            <pre className="mt-2 max-h-48 overflow-auto rounded-md bg-muted p-2 text-xs whitespace-pre-wrap break-all">
                {step.sql}
                {step.params.length ? '\n' + JSON.stringify(step.params) : ''}
            </pre>
        </details>
    ));
    return (
        <section className="rounded-xl border bg-background px-3 py-2 text-sm" data-testid="work-write-batch">
            {pending ? (
                <>
                    <div className="mb-2">{title}</div>
                    {steps}
                    <p className="text-xs text-muted-foreground">{t('partial')}</p>
                    <div className="mt-2 flex flex-wrap justify-end gap-2">
                        <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={() => decide(false)}>
                            {t('reject')}
                        </Button>
                        <Button type="button" size="sm" disabled={disabled} onClick={() => decide(true)}>
                            {t('approve', { count: batch.steps.length })}
                        </Button>
                    </div>
                </>
            ) : (
                <details open={['running', 'failed', 'unknown'].includes(batch.status)}>
                    <summary className="cursor-pointer">{title}</summary>
                    {steps}
                </details>
            )}
        </section>
    );
}
