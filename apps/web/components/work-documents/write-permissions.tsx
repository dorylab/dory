'use client';

import { useEffect, useState, type ReactNode } from 'react';
import type { UIMessage } from 'ai';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useIsMutating, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowUpRight, Check, CircleAlert, CircleCheck, CircleHelp, Clock3, Database, LockKeyhole, ShieldAlert, ShieldCheck, Table2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { isDesktopRuntime } from '@dory/shared/runtime';
import type { ChatMessageMetadata } from '@dory/shared/types/chat';
import type { WorkVerification, WorkActionApproval, WorkWriteBatch, WorkWriteChoice, WorkWriteMode, WorkWriteState } from '@dory/shared/types/work-write';
import type { AnalysisScope } from '@dory/shared/types/work-document';
import { useOrganizationId, useCurrentOrganizationAccess } from '@/app/(app)/[organization]/components/organization-context';
import { Confirmation, ConfirmationAction, ConfirmationActions, ConfirmationRequest, ConfirmationTitle } from '@/components/ai-elements/confirmation';
import { Alert, AlertDescription, AlertTitle } from '@/registry/new-york-v4/ui/alert';
import { Button } from '@/registry/new-york-v4/ui/button';
import { buildExplorerDatabasePath, buildExplorerObjectPath } from '@/lib/explorer/build-path';
import { Popover, PopoverContent, PopoverTrigger } from '@/registry/new-york-v4/ui/popover';
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger } from '@/registry/new-york-v4/ui/select';

const permissionIcons = { read: LockKeyhole, ask: ShieldCheck, full: ShieldAlert };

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

type Action = { action: 'mode'; choice: WorkWriteChoice; revision?: string } | { action: 'decide' | 'decideAction'; id: string; approve: boolean };

export function useWorkWrites(chatId: string | null, scope: AnalysisScope, busy: boolean, messages: UIMessage[], enabled = true) {
    const t = useTranslations('WorkWrites');
    const organizationId = useOrganizationId();
    const viewer = useCurrentOrganizationAccess();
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
    const canQuery = enabled && !!viewer.data?.permissions.work.write;
    const deciding = useIsMutating({ mutationKey: queryKey }) > 0;
    const query = useQuery({
        queryKey,
        queryFn: () => send({ action: 'status', scope }),
        retry: false,
        enabled: canQuery,
        refetchInterval: q => {
            const items = [...(q.state.data?.batches ?? []), ...(q.state.data?.actions ?? [])];
            if (
                deciding ||
                q.state.data?.batches.some(b => b.steps.some(step => step.verification?.status === 'checking')) ||
                q.state.data?.actions?.some(a => a.result?.kind === 'studio' && a.result.verification?.status === 'checking')
            )
                return 1500;
            if (busy || items.some(b => b.status === 'running')) return 2500;
            return items.some(b => b.status === 'pending') ? 15000 : false;
        },
        gcTime: 0,
    });
    const invalidate = query.refetch;
    useEffect(() => {
        if (!busy && canQuery) void invalidate();
    }, [busy, invalidate, canQuery]);
    const mutation = useMutation({
        mutationKey: queryKey,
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
    const state = canQuery && !query.isError ? query.data : undefined;
    const chosen = !state?.saved && draft?.key === key && draft.choice.policyRevision === state?.policyRevision ? draft.choice : undefined;
    const expanded = chosen?.mode === 'full' && !state?.allowFull;
    const mode = state?.writable ? (expanded ? 'ask' : (chosen?.mode ?? state.mode)) : 'read';
    const choice: WorkWriteChoice = { mode, policyRevision: state?.policyRevision };
    const choose = (mode: WorkWriteMode) => {
        const next = { mode, policyRevision: state?.policyRevision };
        if (state?.saved) mutation.mutate({ action: 'mode', choice: next, revision: state.revision });
        else setDraft({ key, choice: next });
    };
    const restriction = !viewer.data?.permissions.work.write && viewer.isSuccess ? 'member' : state?.restricted;
    const hint = query.isError ? t('error') : restriction ? t(restriction) : t(mode + 'Hint');
    const selector = (
        <span title={hint} className="inline-flex min-w-0 items-center">
            <Select value={mode} disabled={busy || !state?.writable || mutation.isPending} onValueChange={v => choose(v as WorkWriteMode)}>
                <SelectTrigger
                    size="sm"
                    aria-label={[t('mode'), t(mode), hint].join(' · ')}
                    className="h-7 min-w-0 rounded-full border-0 bg-transparent px-1.5 py-0 text-[13px] leading-5 font-normal shadow-none transition-colors hover:bg-muted focus-visible:bg-muted focus-visible:ring-0 data-[state=open]:bg-muted dark:bg-transparent dark:hover:bg-muted [&>svg]:hidden"
                >
                    <span className={mode === 'full' ? 'truncate text-orange-700 dark:text-orange-400' : 'truncate'}>{t(mode)}</span>
                </SelectTrigger>
                <SelectContent side="top" align="start" sideOffset={4} collisionPadding={12} className="w-[min(21rem,calc(100vw-1.5rem))] rounded-2xl p-0.5 shadow-lg">
                    <SelectGroup>
                        <SelectLabel className="px-2.5 pt-2 pb-1 text-xs font-medium">{t('mode')}</SelectLabel>
                        {(['read', 'ask', 'full'] as const).map(value => {
                            const ItemIcon = permissionIcons[value];
                            const blocked = value === 'full' && !state?.allowFull;
                            return (
                                <SelectItem
                                    key={value}
                                    value={value}
                                    textValue={t(value)}
                                    disabled={blocked}
                                    className="rounded-xl py-2.5 pr-9 pl-2.5 [&_[data-slot=select-item-indicator]]:right-3"
                                >
                                    <span className="flex items-start gap-2.5">
                                        <ItemIcon className="mt-0.5 size-4" />
                                        <span className="flex min-w-0 flex-col gap-0.5">
                                            <span className="text-[13px] leading-5 font-medium">{t(value)}</span>
                                            <span className="text-xs leading-4 whitespace-normal text-muted-foreground">{t(blocked ? 'blocked' : value + 'Hint')}</span>
                                        </span>
                                    </span>
                                </SelectItem>
                            );
                        })}
                    </SelectGroup>
                </SelectContent>
            </Select>
            {restriction && restriction !== 'expanded' && (
                <Popover>
                    <PopoverTrigger asChild>
                        <Button type="button" variant="ghost" size="icon" className="size-7 rounded-full text-muted-foreground" aria-label={t('why') + ' · ' + hint}>
                            <CircleHelp className="size-3.5" />
                        </Button>
                    </PopoverTrigger>
                    <PopoverContent align="start" side="top" className="max-w-[85vw] space-y-2 text-sm">
                        <p>{hint}</p>
                        {mode === 'read' && restriction === 'scope' && <p>{t('readHint')}</p>}
                        <p className="text-muted-foreground">{t('workspaceActions')}</p>
                    </PopoverContent>
                </Popover>
            )}
        </span>
    );
    const notice = (mutation.isError || query.isError || expanded || state?.restricted === 'expanded') && (
        <p role="alert" className="px-3 pt-2 text-xs text-destructive">
            {mutation.isError || query.isError ? t('error') : t('expanded')}
        </p>
    );

    // A proposal can arrive before its streamed reply. Keep unmatched cards in the conversation until the reply is available.
    const replies = new Map<string, string>();
    for (const message of messages) {
        const requestId = (message.metadata as ChatMessageMetadata | undefined)?.requestId;
        if (message.role === 'assistant' && requestId) replies.set(requestId, message.id);
    }
    const cards = new Map<string | undefined, ReactNode[]>();
    function addCard(requestId: string, card: ReactNode) {
        const messageId = replies.get(requestId);
        const group = cards.get(messageId) ?? [];
        group.push(card);
        cards.set(messageId, group);
    }
    for (const item of state?.actions ?? []) {
        if (item.status === 'pending' && mode !== 'ask') continue;
        addCard(
            item.requestId,
            <ActionCard key={item.id} item={item} disabled={busy || mutation.isPending} decide={approve => mutation.mutate({ action: 'decideAction', id: item.id, approve })} />,
        );
    }
    for (const batch of state?.batches ?? []) {
        if (batch.status === 'pending' && mode !== 'ask') continue;
        addCard(
            batch.requestId,
            <BatchCard key={batch.id} batch={batch} disabled={mutation.isPending} decide={approve => mutation.mutate({ action: 'decide', id: batch.id, approve })} />,
        );
    }
    function cardsFor(messageId?: string) {
        const group = cards.get(messageId);
        return group ? <div className="mt-2 min-w-0 space-y-2">{group}</div> : null;
    }
    function renderReply(messageId: string, content: ReactNode) {
        const actions = state?.actions?.filter(action => replies.get(action.requestId) === messageId);
        const batches = state?.batches.filter(batch => replies.get(batch.requestId) === messageId);
        const completed =
            actions?.some(a => a.status === 'success' && a.result?.kind === 'studio' && a.result.affected !== undefined) ||
            batches?.some(b => b.status === 'success' && b.steps.some(step => step.kind === 'plugin'));
        if (!completed || [...(actions ?? []), ...(batches ?? [])].some(a => a.status === 'pending' || a.status === 'running')) return content;
        return (
            <details className="mt-2 min-w-0">
                <summary className="cursor-pointer text-sm text-muted-foreground">{t('beforeApproval')}</summary>
                {content}
            </details>
        );
    }
    return { renderReply, cardsFor, unmatchedCards: cardsFor(), composer: { notice, selector, choice, pending: mutation.isPending } };
}

function SqliteReview({ input }: { input: Record<string, unknown> }) {
    const t = useTranslations('WorkWrites');
    const table = typeof input.table === 'string' ? input.table : input.count ? 'samples' : null;
    return (
        <div className="grid min-w-0 gap-2">
            <div className="divide-y overflow-hidden rounded-lg border bg-muted/30">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2.5">
                    <span className="text-xs text-muted-foreground">{t('connectionName')}</span>
                    <bdi className="min-w-0 font-medium wrap-anywhere">{String(input.name)}</bdi>
                    <span className="text-xs text-muted-foreground @lg:ml-auto">{t(isDesktopRuntime() ? 'sqliteDesktop' : 'sqliteServer')}</span>
                </div>
                {table && (
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2.5">
                        <span className="inline-flex min-w-0 items-center gap-1.5">
                            <Table2 aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                            <span className="sr-only">{t('sqliteTable')}</span>
                            <bdi className="font-mono text-[13px] font-medium wrap-anywhere">{table}</bdi>
                        </span>
                        <div className="flex flex-wrap gap-1">
                            {['id', 'name', 'email'].map(column => (
                                <code key={column} className="rounded border bg-card px-1.5 py-0.5 text-xs text-muted-foreground">
                                    {column}
                                </code>
                            ))}
                        </div>
                        <span className="text-xs font-medium tabular-nums @lg:ml-auto">{t('sqliteRows', { count: Number(input.count ?? 0) })}</span>
                    </div>
                )}
            </div>
            <p className="text-xs leading-relaxed text-muted-foreground">{t('sqliteNameHint')}</p>
        </div>
    );
}

function ActionCard({ item, disabled, decide }: { item: WorkActionApproval; disabled: boolean; decide: (approve: boolean) => void }) {
    const t = useTranslations('WorkWrites');
    const { organization } = useParams<{ organization: string }>();
    const { input, actionId, status, reason } = item;
    const summary = item.result?.kind === 'studio' ? item.result : undefined;
    const result = item.result?.kind !== 'studio' ? item.result : undefined;
    const sqlite = actionId === 'connection.createLocalSample';
    const target = result && { organization, connectionId: result.connectionId };
    const operation = actionId === 'query.studioChange' ? (summary?.operation ?? input?.operation) : undefined;
    const studio = operation === 'insert' || operation === 'update' || operation === 'delete';
    const title = sqlite
        ? t('newSqlite')
        : studio
          ? [t(`operations.${operation}`), summary?.name ?? item.connectionName, summary?.table ?? input?.table].filter(Boolean).join(' · ')
          : actionId === 'query.studioChange'
            ? t('studioChange')
            : actionId;
    const Icon = sqlite || studio ? Database : ShieldCheck;
    if (status === 'pending' && input) {
        return (
            <Confirmation approval={{ id: item.id }} state="approval-requested" data-testid="work-action-approval" className="@container gap-0 rounded-xl p-0 shadow-xs">
                <ConfirmationRequest>
                    <div className="grid min-w-0 gap-3 p-4">
                        <div className="flex flex-wrap items-center gap-2.5">
                            <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary">
                                <Icon aria-hidden className="size-4" />
                            </span>
                            <ConfirmationTitle className="min-w-0 flex-1 font-semibold wrap-anywhere">{title}</ConfirmationTitle>
                            <span className="rounded-full bg-primary/10 px-2.5 py-1 text-xs font-medium text-primary">{t('awaitingApproval')}</span>
                        </div>
                        {sqlite ? (
                            <SqliteReview input={input} />
                        ) : (
                            <pre dir="ltr" className="max-h-48 w-full overflow-auto rounded-md bg-muted p-2 text-xs whitespace-pre-wrap break-all">
                                {JSON.stringify(input, null, 2)}
                            </pre>
                        )}
                    </div>
                    <div className="flex flex-col gap-3 rounded-b-xl border-t bg-muted/20 px-4 py-3 @xl:flex-row @xl:items-center">
                        <p className="flex flex-1 items-start gap-1.5 text-xs leading-5 text-muted-foreground">
                            <Clock3 aria-hidden className="mt-0.5 size-3.5 shrink-0" />
                            {t('actionExpiry')}
                        </p>
                        <ConfirmationActions className="self-stretch @xl:self-center">
                            <ConfirmationAction data-testid="reject-work-action" variant="outline" disabled={disabled} onClick={() => decide(false)}>
                                {t('reject')}
                            </ConfirmationAction>
                            <ConfirmationAction data-testid="approve-work-action" disabled={disabled} onClick={() => decide(true)}>
                                <Check aria-hidden className="size-3.5" />
                                {sqlite ? t('approveCreate') : t('approve', { count: 1 })}
                            </ConfirmationAction>
                        </ConfirmationActions>
                    </div>
                </ConfirmationRequest>
            </Confirmation>
        );
    }
    const check = summary?.verification;
    const warning = check?.status === 'inconclusive' || check?.status === 'mismatch';
    const StatusIcon = warning || reason ? CircleAlert : status === 'success' ? CircleCheck : Icon;
    return (
        <Alert data-testid="work-action-approval" className={warning || reason ? 'rounded-xl [&>svg]:text-destructive' : 'rounded-xl [&>svg]:text-primary'}>
            <StatusIcon aria-hidden />
            <AlertTitle className="line-clamp-none wrap-anywhere">
                {sqlite && status === 'success' ? (
                    t('sqliteCreated')
                ) : (
                    <>
                        {t(status)} · {title}
                    </>
                )}
            </AlertTitle>
            <AlertDescription className="min-w-0 wrap-anywhere">
                {status === 'success' && summary?.affected !== undefined && <span>{t('affected', { count: summary.affected })}</span>}
                {check && <Verification check={check} operation={summary?.operation} />}
                {reason && <p className="text-xs text-destructive">{t('reasons.' + reason)}</p>}
                {result && target && (
                    <>
                        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
                            <Link
                                prefetch={false}
                                href={
                                    result.table
                                        ? buildExplorerObjectPath(target, { database: result.database, objectKind: 'table', name: result.table })
                                        : buildExplorerDatabasePath(target, result.database)
                                }
                                className="inline-flex min-w-0 items-center gap-1 font-medium text-foreground underline-offset-4 hover:underline"
                            >
                                <span>
                                    {result.name} / {result.database}
                                    {result.table && ' / ' + result.table}
                                </span>
                                <ArrowUpRight aria-hidden className="size-3.5 shrink-0" />
                            </Link>
                            {result.table && <span className="text-xs tabular-nums">{t('verifiedRows', { count: result.rowCount })}</span>}
                        </div>
                        {result.renamed && <p className="text-xs">{t('sqliteRenamed')}</p>}
                    </>
                )}
            </AlertDescription>
        </Alert>
    );
}

function Verification({ check, operation }: { check: WorkVerification; operation?: string }) {
    const t = useTranslations('WorkWrites');
    return (
        <div role="status" className="space-y-1">
            <p className={check.status === 'mismatch' || check.status === 'inconclusive' ? 'font-medium text-destructive' : 'font-medium text-foreground'}>
                {t(check.status === 'matched' && operation === 'delete' ? 'verifiedDelete' : `verification.${check.status}`)}
            </p>
            {check.status !== 'checking' && <p className="text-xs text-muted-foreground">{check.model ? t('modelCheck', { model: check.model }) : t('directCheck')}</p>}
        </div>
    );
}

function BatchCard({ batch, disabled, decide }: { batch: WorkWriteBatch; disabled: boolean; decide: (approve: boolean) => void }) {
    const t = useTranslations('WorkWrites');
    const pending = batch.status === 'pending';
    const plugin = batch.steps[0]?.kind === 'plugin' ? batch.steps[0] : undefined;
    const operation = plugin && (plugin.pluginMethod ?? plugin.table).replace(/^workWrite_/, '');
    const label = operation === 'insert' || operation === 'update' || operation === 'delete' ? t('operations.' + operation) : operation?.replaceAll('_', ' ');
    const table = plugin ? (plugin.pluginMethod ? plugin.table : '') : batch.database;
    const affected = batch.steps.length === 1 && batch.status === 'success' ? batch.steps[0].affected : undefined;
    const title = (
        <span className="font-medium [overflow-wrap:anywhere]">
            {t(batch.status)} · {batch.connection}
            {table && ' / ' + table}
            {label && ' · ' + label}
            {affected !== undefined && <> · {t('affected', { count: affected })}</>}
        </span>
    );
    const steps = batch.steps.map((step, i) => (
        <details key={i} open={pending && step.kind === 'plugin'} className="border-t py-2">
            <summary className="cursor-pointer [overflow-wrap:anywhere]">
                {i + 1}. {plugin ? label : t('operations.' + step.kind)} {plugin ? table : step.table}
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
                {step.kind === 'plugin' ? step.params[0] : step.params.length ? '\n' + JSON.stringify(step.params) : ''}
            </pre>
        </details>
    ));
    if (pending) {
        return (
            <Confirmation approval={{ id: batch.id }} state="approval-requested" data-testid="work-write-batch" className="items-stretch">
                <ConfirmationRequest>
                    <ConfirmationTitle className="text-foreground">{title}</ConfirmationTitle>
                    {steps}
                    <p className="text-xs text-muted-foreground">{t('partial')}</p>
                    <ConfirmationActions>
                        <ConfirmationAction variant="outline" disabled={disabled} onClick={() => decide(false)}>
                            {t('reject')}
                        </ConfirmationAction>
                        <ConfirmationAction disabled={disabled} onClick={() => decide(true)}>
                            {t('approve', { count: batch.steps.length })}
                        </ConfirmationAction>
                    </ConfirmationActions>
                </ConfirmationRequest>
            </Confirmation>
        );
    }
    return (
        <Alert data-testid="work-write-batch">
            <details className="col-start-2" open={['running', 'failed', 'unknown'].includes(batch.status)}>
                <summary className="cursor-pointer">{title}</summary>
                {steps}
            </details>
            {plugin?.verification && (
                <AlertDescription>
                    <Verification check={plugin.verification} operation={operation} />
                </AlertDescription>
            )}
        </Alert>
    );
}
