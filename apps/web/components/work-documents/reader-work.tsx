'use client';
import { useAiAvailability } from '@/lib/client/ai-availability';

import { useState, type ReactNode } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import type { ReaderWork, ReaderWorkSummary, SharedWorkEntry } from '@dory/shared/types/report-grant';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { createSerializer, parseAsString } from 'nuqs';
import { toast } from 'sonner';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Textarea } from '@/registry/new-york-v4/ui/textarea';

import { useCurrentOrganizationAccess } from '@/app/(app)/[organization]/components/organization-context';
import { DelayedLoader } from '@/components/ui/delayed-loader';
import { authFetch } from '@/lib/client/auth-fetch';
import type { ReaderControls, ReaderSelection } from '@/lib/work-documents/report-publication';
import { ReaderControlFields } from './reader-controls';
import { SharedText } from './shared-code';
import { useWorkReportStage } from './work-report-rollout';

type Source = { id: string; kind: 'report' | 'work'; title: string; version?: number; html?: string; entries?: SharedWorkEntry[]; controls?: ReaderControls };
type Detail = { work: ReaderWork; source: Source };
type Change =
    | { op: 'new'; resume: boolean; selection?: ReaderSelection }
    | { op: 'read'; id: string }
    | ({ id: string; revision: number } & ({ op: 'delete' } | { op: 'ask'; question: string } | { op: 'draft'; draft: string } | { op: 'select'; selection: ReaderSelection }));
const workUrl = createSerializer({ sharedWork: parseAsString });
const listKey = 'reader-work-list';

async function request<T>(shareId?: string, input?: Change, signal?: AbortSignal) {
    const response = await authFetch('/api/shared-reader' + (shareId ? '/' + encodeURIComponent(shareId) : '?works=1'), {
        signal,
        ...(input ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'work', input }) } : {}),
    });
    if (!response.ok) throw new Error(String(response.status));
    return (await response.json()) as T;
}

export function StartReaderWork({
    shareId,
    selection,
    resume = false,
    disabled = false,
    refresh,
}: {
    shareId: string;
    selection?: ReaderSelection;
    resume?: boolean;
    disabled?: boolean;
    refresh: () => Promise<void>;
}) {
    const { organization } = useParams<{ organization: string }>();
    const router = useRouter();
    const client = useQueryClient();
    const t = useTranslations('ReportGrant');
    const enabled = useWorkReportStage('P4');
    const start = useMutation({
        gcTime: 0,
        mutationFn: () => request<Detail>(shareId, { op: 'new', resume, selection }),
        onSuccess: ({ work }) => {
            void client.invalidateQueries({ queryKey: [listKey] });
            router.push(workUrl('/' + organization + '/work', { sharedWork: shareId + '.' + work.id }));
        },
        onError: async error => {
            toast.error(t(error.message === '422' ? 'workLimit' : 'blocked'));
            await refresh();
        },
    });
    if (!enabled) return null;
    return (
        <Button size="sm" disabled={start.isPending || disabled} onClick={() => start.mutate()}>
            {t(resume ? 'continueWork' : 'newWork')}
        </Button>
    );
}

export function ReaderWorkList({ active, query, disabled, onSelect }: { active: string | null; query: string; disabled: boolean; onSelect: (value: string) => void }) {
    const t = useTranslations('ReportGrant');
    const identity = useCurrentOrganizationAccess().data?.userId;
    const { organization } = useParams<{ organization: string }>();
    const enabled = useWorkReportStage('P4');
    const list = useQuery({
        queryKey: [listKey, organization, identity],
        enabled: enabled && !!identity,
        queryFn: ({ signal }) => request<{ items: ReaderWorkSummary[] }>(undefined, undefined, signal),
        gcTime: 0,
        retry: false,
        refetchInterval: 30000,
    });
    const items = list.data?.items.filter(item => (item.title + ' ' + (item.firstQuestion ?? '')).toLocaleLowerCase().includes(query));
    if (!enabled || list.isError || !items?.length) return null;
    return (
        <section aria-label={t('myAnalyses')} className="mb-3">
            <h3 className="px-2 py-1 text-xs font-medium text-muted-foreground">{t('myAnalyses')}</h3>
            {items.map(item => {
                const ref = item.shareId + '.' + item.id;
                return (
                    <Button
                        key={ref}
                        disabled={disabled}
                        variant={active === ref ? 'secondary' : 'ghost'}
                        aria-current={active === ref ? 'page' : undefined}
                        className="h-auto w-full min-w-0 flex-col items-start gap-0 px-2 py-1 text-left"
                        onClick={() => onSelect(ref)}
                    >
                        <span className="w-full truncate">{item.firstQuestion ?? item.title}</span>
                        <span className="w-full truncate text-xs text-muted-foreground">
                            {t(item.kind)}
                            {item.version ? ' · v' + item.version : ''}
                            {item.firstQuestion ? ' · ' + item.title : ''}
                        </span>
                    </Button>
                );
            })}
        </section>
    );
}

export function WorkSurface({ reference, children, onClose }: { reference: string | null; children: ReactNode; onClose: () => void }) {
    const access = useCurrentOrganizationAccess();
    const enabled = useWorkReportStage('P4');
    const { organization } = useParams<{ organization: string }>();
    const t = useTranslations('ReportGrant');
    if (!reference) return children;
    if (access.isPending) return <DelayedLoader />;
    const [shareId, id, ...rest] = reference.split('.');
    if (!enabled || !access.data?.userId || !shareId || !id || rest.length) return <p role="alert">{t('expired')}</p>;
    const identity = access.data.userId;
    return <ReaderConversation key={organization + identity + reference} {...{ shareId, id, identity, organization, onClose }} />;
}

function ReaderConversation({ shareId, id, identity, organization, onClose }: { shareId: string; id: string; identity: string; organization: string; onClose: () => void }) {
    const interactive = useWorkReportStage('P3');
    const ai = useAiAvailability();
    const t = useTranslations('ReportGrant');
    const client = useQueryClient();
    const key = ['reader-work', organization, identity, shareId, id];
    const list = [listKey, organization, identity];
    const [draft, setDraft] = useState<string>();
    const [confirm, setConfirm] = useState(false);
    const detail = useQuery({
        queryKey: key,
        queryFn: ({ signal }) => request<Detail>(shareId, { op: 'read', id }, signal),
        gcTime: 0,
        retry: false,
        refetchInterval: 30000,
    });
    const change = useMutation({
        gcTime: 0,
        mutationFn: (input: Change) => request<Detail | null>(shareId, input),
        onSuccess: async (result, input) => {
            if (!result) onClose();
            else {
                if (input.op === 'ask' || input.op === 'draft') setDraft(undefined);
                if (input.op === 'draft') toast.success(t('saved'));
                await client.invalidateQueries({ queryKey: key });
            }
            await client.invalidateQueries({ queryKey: list });
        },
        onError: async (error, input) => {
            toast.error(t(error.message === '409' ? 'workConflict' : input.op === 'ask' ? 'askFailed' : 'blocked'));
            await Promise.all([client.invalidateQueries({ queryKey: key }), client.invalidateQueries({ queryKey: list })]);
        },
    });
    if (detail.isPending) return <DelayedLoader />;
    if (!detail.data || detail.isError)
        return (
            <p role="alert" className="p-4">
                {t('expired')}
            </p>
        );
    const { work, source } = detail.data;
    const target = { id, revision: work.revision };
    const question = draft ?? work.draft;
    const busy = change.isPending || detail.isFetching;
    return (
        <main className="mx-auto flex min-h-0 w-full max-w-4xl flex-1 flex-col" data-testid="reader-work">
            <header className="flex flex-wrap items-center gap-2 border-b px-4 py-3">
                <div className="mr-auto min-w-0">
                    <h1 className="truncate font-semibold">{source.title}</h1>
                    <Link href={'/' + organization + '/reports/shared/' + shareId} className="text-xs text-muted-foreground hover:underline">
                        {t('source')} · {t(source.kind)}
                        {source.version ? ' · v' + source.version : ''}
                    </Link>
                </div>
                <Button variant="ghost" size="sm" disabled={busy} onClick={() => setConfirm(!confirm)}>
                    {t(confirm ? 'keep' : 'removeWork')}
                </Button>
                {confirm && (
                    <Button size="sm" variant="destructive" disabled={busy} onClick={() => change.mutate({ ...target, op: 'delete' })}>
                        {t('confirmRemove')}
                    </Button>
                )}
            </header>
            <div className="min-h-0 flex-1 space-y-4 overflow-auto px-4 py-3 text-sm">
                {interactive && source.controls && (
                    <ReaderControlFields
                        key={JSON.stringify(source.controls)}
                        controls={source.controls}
                        pending={busy}
                        apply={selection => change.mutate({ ...target, op: 'select', selection })}
                    />
                )}
                <details open={!work.questions.length} className="rounded-md border p-3">
                    <summary className="cursor-pointer text-sm font-medium">{t('reader')}</summary>
                    {source.html && <iframe sandbox="" title={source.title} className="mt-2 h-[42dvh] w-full rounded-md border" srcDoc={source.html} />}
                    {source.entries?.map(({ role, text }, index) => (
                        <section key={index} className="mt-2">
                            <h2 className="font-medium">{t(role)}</h2>
                            <SharedText text={text} />
                        </section>
                    ))}
                </details>
                {work.questions.map((turn, index) => (
                    <section key={index} className="space-y-2 whitespace-pre-wrap break-words">
                        <div className="rounded-md bg-muted p-3">
                            {turn.selection && (
                                <p className="mb-1 text-xs text-muted-foreground">
                                    {[
                                        turn.selection.narrow,
                                        ...(turn.selection.values ?? []).map((value, i) => [source.controls?.inputs[i]?.label, value, source.controls?.inputs[i]?.unit].join(' ')),
                                    ]
                                        .filter(Boolean)
                                        .join(' · ')}
                                </p>
                            )}
                            <SharedText text={turn.question} />
                        </div>
                        <SharedText text={turn.answer} />
                    </section>
                ))}
            </div>
            <form
                className="grid gap-2 border-t p-4"
                onSubmit={async e => {
                    e.preventDefault();
                    if (question.trim() && !busy && (await ai.confirm({ toast: true }))) change.mutate({ ...target, op: 'ask', question });
                }}
            >
                <p className="text-xs text-muted-foreground">{t('myHint')}</p>
                <Textarea
                    aria-label={t('question')}
                    placeholder={t('question')}
                    value={question}
                    disabled={change.isPending}
                    onChange={e => setDraft(e.target.value)}
                    maxLength={3000}
                />
                <div className="flex justify-end gap-2">
                    <Button type="button" variant="outline" disabled={busy || question === work.draft} onClick={() => change.mutate({ ...target, op: 'draft', draft: question })}>
                        {t('saveDraft')}
                    </Button>
                    <Button disabled={!question.trim() || busy} type="submit">
                        {t('submit')}
                    </Button>
                </div>
            </form>
        </main>
    );
}
