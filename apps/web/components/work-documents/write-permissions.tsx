'use client';

import { SmartCodeBlock } from '@/components/@dory/ui/code-block/code-block';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import type { UIMessage } from 'ai';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useIsMutating, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowUpRight, Check, CircleHelp, Clock3, Database, LockKeyhole, PencilLine, ShieldAlert, ShieldCheck, Table2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { isDesktopRuntime } from '@dory/shared/runtime';
import type { ChatMessageMetadata } from '@dory/shared/types/chat';
import type { WorkActionApproval, WorkWriteBatch, WorkWriteChoice, WorkWriteMode, WorkWriteState } from '@dory/shared/types/work-write';
import { pendingActions } from '@/lib/chat-context/work-queue';
import type { AnalysisScope } from '@dory/shared/types/work-document';
import { useOrganizationId, useCurrentOrganizationAccess } from '@/app/(app)/[organization]/components/organization-context';
import { Confirmation, ConfirmationAction, ConfirmationActions, ConfirmationRequest, ConfirmationTitle } from '@/components/ai-elements/confirmation';
import { BatchTrace, SqlReview, WriteTrace } from './write-trace';
import { Button } from '@/registry/new-york-v4/ui/button';
import { buildExplorerDatabasePath, buildExplorerObjectPath } from '@/lib/explorer/build-path';
import { originalWriteText, type VisibleApproval } from '@/lib/chat-context/approval-display';
import { projectApprovalMessages } from '@/lib/chat-context/transport';
import { Popover, PopoverContent, PopoverTrigger } from '@/registry/new-york-v4/ui/popover';
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger } from '@/registry/new-york-v4/ui/select';

import { RecordInputs, RecordWrite } from './record-write';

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

export function useWorkWrites(chatId: string | null, scope: AnalysisScope, busy: boolean, messages: UIMessage[], enabled = true, sourceNames?: Record<string, string>) {
    const t = useTranslations('WorkWrites');
    const { organization } = useParams<{ organization: string }>();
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
    const [editing, setEditing] = useState<{ key: string; requestId: string; text: string }>();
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
        onSettled: () => {
            // A decision can also expire another proposal. Refresh the list even
            // when the user has already switched away from the affected session.
            void client.invalidateQueries({ queryKey: ['data-agent', organization] });
            void client.invalidateQueries({ queryKey: ['agent-history', organization, sessionId] });
            return client.invalidateQueries({ queryKey: ['work-writes', organizationId] });
        },
    });
    const state = canQuery && !query.isError ? query.data : undefined;
    const projected = useMemo(() => projectApprovalMessages(messages, state), [messages, state]);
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
            <Select value={mode} disabled={busy || !state?.writable || mutation.isPending} onValueChange={v => v !== null && choose(v as WorkWriteMode)}>
                <SelectTrigger
                    size="sm"
                    aria-label={[t('mode'), t(mode), hint].join(' · ')}
                    className="h-7 min-w-0 rounded-full border-0 bg-transparent px-1.5 py-0 text-[13px] leading-5 font-normal shadow-none transition-colors hover:bg-muted focus-visible:bg-muted focus-visible:ring-0 data-popup-open:bg-muted dark:bg-transparent dark:hover:bg-muted [&>svg]:hidden"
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
                                    label={t(value)}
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
                    <PopoverTrigger
                        render={<Button type="button" variant="ghost" size="icon" className="size-7 rounded-full text-muted-foreground" aria-label={t('why') + ' · ' + hint} />}
                    >
                        <CircleHelp className="size-3.5" />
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

    // Cards can arrive before the assistant message. A later turn must never
    // borrow its receipts or its retry draft, even if a request ID is reused.
    const replies = new Map<string, string>();
    const userMessages = new Map<string, UIMessage>();
    const originals = new Map<string, string>();
    for (const message of messages) {
        if (message.role === 'user') userMessages.set(message.id, message);
        const metadata = message.metadata as ChatMessageMetadata | undefined;
        if (message.role !== 'assistant' || !metadata?.requestId) continue;
        replies.set(metadata.requestId, message.id);
        if (typeof metadata.userMessageId === 'string') originals.set(metadata.requestId, metadata.userMessageId);
    }
    const groups = new Map<string | undefined, { requestId: string; items: VisibleApproval[]; cards: ReactNode[] }>();
    function add(requestId: string, item: VisibleApproval, card: ReactNode) {
        const id = replies.get(requestId);
        const group = groups.get(id) ?? { requestId, items: [], cards: [] };
        if (group.items.some(other => other.id === item.id)) return;
        group.items.push({ id: item.id, status: item.status });
        group.cards.push(card);
        groups.set(id, group);
    }
    function canDecide(requestId: string) {
        return mode === 'ask' || (mode === 'full' && state?.approvalOnlyRequestId === requestId);
    }
    for (const item of state?.actions ?? []) {
        if (item.status === 'pending' && !canDecide(item.requestId)) continue;
        add(
            item.requestId,
            item,
            <ActionCard
                key={item.id}
                item={item}
                sourceName={typeof item.input?.id === 'string' ? sourceNames?.[item.input.id] : undefined}
                disabled={busy || deciding}
                decide={approve => mutation.mutate({ action: 'decideAction', id: item.id, approve })}
            />,
        );
    }
    for (const batch of state?.batches ?? []) {
        const plugin = mode === 'full' && batch.steps.length === 1 && batch.steps[0].kind === 'plugin';
        if (batch.status === 'pending' && !canDecide(batch.requestId) && !plugin) continue;
        add(
            batch.requestId,
            batch,
            <BatchCard key={batch.id} batch={batch} disabled={deciding} decide={approve => mutation.mutate({ action: 'decide', id: batch.id, approve })} />,
        );
    }
    const canEdit = (id: string) => mode !== 'read' && !!state?.editableRequestIds?.includes(id);
    function approvalFor(messageId?: string) {
        const group = groups.get(messageId);
        if (!group) return;
        const { requestId, items, cards } = group;
        const text = messageId && canEdit(requestId) ? originalWriteText(userMessages.get(originals.get(requestId) ?? '')) : '';
        const total = state?.approvalReceipts?.filter(item => item.requestId === requestId).length ?? items.length;
        return {
            items,
            total,
            content: (
                <div className="my-2 min-w-0 space-y-1.5" key={'receipts-' + requestId}>
                    {cards}
                    {text && (
                        <Button
                            size="sm"
                            type="button"
                            variant="outline"
                            className="ml-6"
                            disabled={busy || deciding || editing?.key === key}
                            onClick={() => setEditing({ key, requestId, text })}
                        >
                            <PencilLine aria-hidden className="size-3.5" />
                            {t('Trace.edit')}
                        </Button>
                    )}
                </div>
            ),
        };
    }
    const queueBlocked = Boolean(enabled && (deciding || query.isFetching || pendingActions(state)));
    // Approval state may have changed on the server since the last streaming poll.
    const verifyQueue = async () => {
        if (!canQuery || !state || deciding) return false;
        const result = await query.refetch({ cancelRefetch: false });
        const next = result.data;
        return Boolean(
            result.isSuccess &&
            next &&
            !pendingActions(next) &&
            state.mode === next.mode &&
            state.writable === next.writable &&
            state.policyRevision === next.policyRevision &&
            state.allowFull === next.allowFull,
        );
    };
    const retry = editing?.key === key ? { ...editing, allowed: canEdit(editing.requestId), cancel: () => setEditing(undefined) } : undefined;
    // The read-only placeholder must never overwrite the saved mode on a fast send after reload.
    const loading = enabled && (viewer.isLoading || (canQuery && query.isPending));
    return {
        queueBlocked,
        hasPending: Boolean(enabled && pendingActions(state)),
        verifyQueue,
        messages: projected,
        approvalFor,
        unmatchedCards: approvalFor()?.content,
        composer: { notice, selector, choice, loading, pending: deciding, retry },
    };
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

type Decision = { disabled: boolean; decide: (approve: boolean) => void };

function ApprovalFooter({ action, sqlite, disabled, decide, count }: Decision & { action?: boolean; sqlite?: boolean; count?: number }) {
    const t = useTranslations('WorkWrites');
    return (
        <div className={count ? 'flex flex-wrap items-center justify-end gap-x-4 gap-y-2' : 'flex flex-col gap-3 px-4 pb-3 @xl:flex-row @xl:items-center'}>
            <p className="flex min-w-40 flex-1 items-start gap-1.5 text-xs leading-5 text-muted-foreground">
                <Clock3 aria-hidden className="mt-0.5 size-3.5 shrink-0" />
                {count ? t(count > 1 ? 'partial' : 'Trace.expires') : t('actionExpiry')}
            </p>
            <ConfirmationActions className="self-stretch @xl:self-center">
                <ConfirmationAction data-testid={action ? 'reject-work-action' : undefined} variant="outline" disabled={disabled} onClick={() => decide(false)}>
                    {t('reject')}
                </ConfirmationAction>
                <ConfirmationAction data-testid={action ? 'approve-work-action' : undefined} disabled={disabled} onClick={() => decide(true)}>
                    <Check aria-hidden className="size-3.5" />
                    {sqlite ? t('approveCreate') : t('Trace.approveRun')}
                </ConfirmationAction>
            </ConfirmationActions>
        </div>
    );
}

function ActionCard({ item, disabled, decide, sourceName }: { item: WorkActionApproval; sourceName?: string } & Decision) {
    const t = useTranslations('WorkWrites');
    const { organization } = useParams<{ organization: string }>();
    const { input, actionId, status, reason } = item;
    if (item.result?.kind === 'studio') {
        const summary = item.result;
        return (
            <div data-testid="work-action-approval" data-state={status}>
                <RecordWrite
                    connection={summary.name}
                    table={summary.table}
                    operation={summary.operation}
                    status={status}
                    affected={summary.affected}
                    check={summary.verification}
                    reason={reason}
                />
            </div>
        );
    }
    const result = item.result;
    const sqlite = actionId === 'connection.createLocalSample';
    const target = result && { organization, connectionId: result.connectionId };
    const operation = actionId === 'query.studioChange' ? input?.operation : undefined;
    const studio = operation === 'insert' || operation === 'update' || operation === 'delete';
    const actionTitleKey = `actions.${actionId}Label`;
    const fileCopy = result?.kind === 'duckdbCopy' || (actionId === 'connection.duplicate' && input?.copyDatabase === true);
    const title = fileCopy
        ? t('copyDuckDb')
        : sqlite
          ? t('newSqlite')
          : studio
            ? [t(`operations.${operation}`), item.connectionName, input?.table].filter(Boolean).join(' · ')
            : actionId === 'query.studioChange'
              ? t('studioChange')
              : t.has(actionTitleKey)
                ? t(actionTitleKey)
                : t('workspaceAction');
    const Icon = sqlite || studio || fileCopy ? Database : ShieldCheck;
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
                        ) : actionId === 'connection.duplicate' && typeof input.id === 'string' ? (
                            <div className="space-y-1 rounded-md bg-muted p-3 text-sm wrap-anywhere">
                                {sourceName && <p className="font-medium">{sourceName}</p>}
                                <p className="font-mono text-xs text-muted-foreground">{input.id}</p>
                                <p>{t(fileCopy ? 'copyFileHint' : 'copySettingsHint')}</p>
                            </div>
                        ) : (
                            <SmartCodeBlock value={JSON.stringify(input, null, 2)} type="json" maxHeightClassName="max-h-48" />
                        )}
                    </div>
                    <ApprovalFooter action sqlite={sqlite} disabled={disabled} decide={decide} />
                </ConfirmationRequest>
            </Confirmation>
        );
    }
    const label = sqlite && status === 'success' ? t('sqliteCreated') : [t(status), title].join(' · ');
    return (
        <WriteTrace status={status} title={label} testId="work-action-approval" expanded={result ? true : undefined}>
            {reason || result ? (
                <div className="min-w-0 space-y-1 text-xs wrap-anywhere">
                    {reason && <p className="text-destructive">{t('reasons.' + reason)}</p>}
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
                            {result.kind !== 'duckdbCopy' && result.renamed && <p className="text-xs">{t('sqliteRenamed')}</p>}
                        </>
                    )}
                </div>
            ) : null}
        </WriteTrace>
    );
}

function BatchCard({ batch, disabled, decide }: { batch: WorkWriteBatch } & Decision) {
    const pending = batch.status === 'pending';
    if (!batch.steps.length || batch.status === 'rejected' || batch.status === 'expired') return <BatchTrace batch={batch} />;
    const step = batch.steps[0];
    if (step.kind === 'plugin' && batch.steps.length === 1) {
        const record = (
            <RecordWrite
                connection={batch.connection}
                table={step.pluginMethod ? step.table : ''}
                operation={(step.pluginMethod ?? step.table).replace(/^workWrite_/, '')}
                status={batch.status}
                affected={step.affected}
                check={step.verification}
                reason={step.reason}
                warnings={step.warnings}
            />
        );
        if (!pending)
            return (
                <div data-testid="work-write-batch" data-state={batch.status}>
                    {record}
                </div>
            );
        return (
            <Confirmation approval={{ id: batch.id }} state="approval-requested" data-testid="work-write-batch" className="@container gap-0 rounded-xl p-0 shadow-xs">
                <ConfirmationRequest>
                    {record}
                    <RecordInputs raw={String(step.params[0] ?? '')} table={step.table} />
                    <ApprovalFooter disabled={disabled} decide={decide} />
                </ConfirmationRequest>
            </Confirmation>
        );
    }
    if (!pending) return <BatchTrace batch={batch} />;
    return (
        <Confirmation approval={{ id: batch.id }} state="approval-requested" data-testid="work-write-batch" data-state="pending" className="rounded-xl gap-3">
            <ConfirmationRequest>
                <SqlReview batch={batch} />
                <ApprovalFooter count={batch.steps.length} disabled={disabled} decide={decide} />
            </ConfirmationRequest>
        </Confirmation>
    );
}
