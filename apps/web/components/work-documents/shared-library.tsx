'use client';
import { useAiAvailability } from '@/lib/client/ai-availability';
import { useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Checkbox } from '@/registry/new-york-v4/ui/checkbox';
import { Input } from '@/registry/new-york-v4/ui/input';
import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from '@/registry/new-york-v4/ui/select';
import { Textarea } from '@/registry/new-york-v4/ui/textarea';
import type { GrantAction, SharedDisplay, SharedEditingState, SharedQuestion, SharedWorkEntry } from '@dory/shared/types/report-grant';
import type { AutomationView } from '@dory/shared/types/report-automation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowUp, ArrowDown } from 'lucide-react';
import { useTranslations, useLocale } from 'next-intl';
import { useQueryStates } from 'nuqs';
import { toast } from 'sonner';

import { authFetch } from '@/lib/client/auth-fetch';
import { DelayedLoader } from '@/components/ui/delayed-loader';
import type { ReaderControls, ReaderSelection } from '@/lib/work-documents/report-publication';
import { serializeSharedList, sharedListParsers } from '@/lib/work-documents/shared-list-state';
import { useCurrentOrganizationAccess } from '@/app/(app)/[organization]/components/organization-context';
import { EmbedCode, SharedText } from './shared-code';
import { shareCode } from './report-grant-fields';
import { StartReaderWork } from './reader-work';
import { useWorkReportStage } from './work-report-rollout';
import { ReaderControlFields } from './reader-controls';
import { ReportSubscribeButton } from './report-automation';

type SharedItem = { id: string; documentId?: string; title: string; version?: number; kind: 'report' | 'work'; actions: GrantAction[]; expiresAt: string };
type Editor = { revision: number; fields: Array<SharedDisplay & { id: string; title: string; span: 1 | 2 | 3 | 4 }>; draft: SharedEditingState | null };
type ChildGrant = { id: string; kind: 'member' | 'link' | 'embed'; origin: string | null; email: string | null; expiresAt: string };
type Detail = SharedItem & { managed?: ChildGrant[]; controls?: ReaderControls; html?: string; entries?: SharedWorkEntry[]; questions: SharedQuestion[]; editor?: Editor };

async function request<T>(path: string, signal?: AbortSignal, body?: unknown) {
    const response = await authFetch(path, { signal, ...(body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}) });
    if (!response.ok) throw new Error(String(response.status));
    return (await response.json()) as T;
}

function SharedEditor({ editor, path, refresh }: { editor: Editor; path: string; refresh: () => Promise<void> }) {
    const t = useTranslations('ReportGrant');
    const baseline = () => ({ revision: editor.revision, placements: editor.fields.map(({ id, span }) => ({ id, span })) });
    const [draft, setDraft] = useState<SharedEditingState>(() => editor.draft ?? baseline());
    const stale = draft.revision !== editor.revision;
    const invalid = draft.placements.some(p => p.title !== undefined && (!p.title.trim() || /[<>]/.test(p.title)));
    const change = useMutation({
        mutationFn: (action: 'draft' | 'save' | 'cancel') =>
            request<{ revision?: number }>(path, undefined, { action: action === 'cancel' ? 'draft' : action, draft: action === 'cancel' ? null : draft }),
        onSuccess: async (result, action) => {
            toast.success(t('saved'));
            if (action === 'cancel') setDraft(baseline());
            if (action === 'save' && result.revision) setDraft({ ...draft, revision: result.revision });
            await refresh();
        },
        onError: async error => {
            toast.error(t(error.message === '409' ? 'conflict' : 'blocked'));
            await refresh();
        },
    });
    const display = (id: string, patch: SharedDisplay) => setDraft({ ...draft, placements: draft.placements.map(item => (item.id === id ? { ...item, ...patch } : item)) });
    const move = (index: number, by: number) => {
        const placements = draft.placements.slice();
        placements.splice(index + by, 0, ...placements.splice(index, 1));
        setDraft({ ...draft, placements });
    };
    return (
        <section className="grid gap-3 rounded-md border p-4 text-sm">
            <h2 className="font-medium">
                {t('edit')} · {t('baseline', { revision: draft.revision })}
            </h2>
            <p className="text-xs text-muted-foreground">{t('editHint')}</p>
            {stale && (
                <div className="grid gap-2 rounded-md bg-muted p-3">
                    <p role="alert">{t('conflict')}</p>
                    <p>
                        {t('current')} · {editor.fields.map(item => item.title + ' (' + item.span + '/4)').join(' → ')}
                    </p>
                    <Button size="sm" variant="outline" onClick={() => setDraft({ ...draft, revision: editor.revision })}>
                        {t('review')}
                    </Button>
                </div>
            )}
            {draft.placements.map(({ id, span, title, precision, chartType }, index) => {
                const field = editor.fields.find(f => f.id === id);
                return (
                    <div key={id} className="flex flex-wrap items-center gap-2">
                        <Input
                            className="min-w-32 flex-1"
                            aria-label={t('componentTitle', { n: index + 1 })}
                            maxLength={300}
                            value={title ?? field?.title ?? ''}
                            onChange={event => setDraft({ ...draft, placements: draft.placements.map(item => (item.id === id ? { ...item, title: event.target.value } : item)) })}
                        />
                        {field?.chartType && (
                            <Select
                                value={chartType ?? field.chartType}
                                onValueChange={value => {
                                    if (value === 'bar' || value === 'line' || value === 'area') display(id, { chartType: value });
                                }}
                            >
                                <SelectTrigger aria-label={t('chartType')}>
                                    <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                    {(['bar', 'line', 'area'] as const).map(type => (
                                        <SelectItem key={type} value={type}>
                                            {t(type)}
                                        </SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                        )}
                        {field?.precision !== undefined && (
                            <Select
                                value={String((precision === undefined ? field.precision : precision) ?? 'auto')}
                                onValueChange={value => display(id, { precision: value === 'auto' ? null : Number(value) })}
                            >
                                <SelectTrigger aria-label={t('decimals')}>
                                    <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                    <SelectItem value="auto">{t('autoDecimals')}</SelectItem>
                                    {Array.from({ length: 13 }, (_, n) => (
                                        <SelectItem key={n} value={String(n)}>
                                            {t('decimals')} · {n}
                                        </SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                        )}
                        <Select
                            value={String(span)}
                            onValueChange={value => {
                                const width = Number(value);
                                if (width === 1 || width === 2 || width === 3 || width === 4)
                                    setDraft({ ...draft, placements: draft.placements.map(item => (item.id === id ? { ...item, span: width } : item)) });
                            }}
                        >
                            <SelectTrigger aria-label={t('width')}>
                                <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                                {[1, 2, 3, 4].map(n => (
                                    <SelectItem key={n} value={String(n)}>
                                        {n}/4
                                    </SelectItem>
                                ))}
                            </SelectContent>
                        </Select>
                        <Button size="icon" variant="ghost" aria-label={t('earlier')} disabled={index === 0} onClick={() => move(index, -1)}>
                            <ArrowUp />
                        </Button>
                        <Button size="icon" variant="ghost" aria-label={t('later')} disabled={index === draft.placements.length - 1} onClick={() => move(index, 1)}>
                            <ArrowDown />
                        </Button>
                    </div>
                );
            })}
            <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="outline" disabled={invalid || change.isPending} onClick={() => change.mutate('draft')}>
                    {t('saveDraft')}
                </Button>
                <Button size="sm" disabled={invalid || stale || change.isPending} onClick={() => change.mutate('save')}>
                    {t('apply')}
                </Button>
                <Button size="sm" variant="ghost" disabled={change.isPending} onClick={() => change.mutate('cancel')}>
                    {t('cancel')}
                </Button>
            </div>
        </section>
    );
}

function SharedDetail({ id, conversation, identity }: { id: string; conversation: boolean; identity: string }) {
    const { organization } = useParams<{ organization: string }>();
    const enabled = useWorkReportStage('P4');
    const canEdit = useWorkReportStage('P1');
    const interactive = useWorkReportStage('P3');
    const path = '/api/shared-reader/' + encodeURIComponent(id);
    const ai = useAiAvailability();
    const t = useTranslations('ReportGrant');
    const p = useTranslations('ReportPublish');
    const client = useQueryClient();
    const [selection, setSelection] = useState<ReaderSelection>();
    const key = ['shared-reader', organization, id, identity, selection];
    const detail = useQuery<Detail>({
        queryKey: key,
        placeholderData: (previous, previousQuery) =>
            previousQuery?.queryKey[1] === organization && previousQuery.queryKey[2] === id && previousQuery.queryKey[3] === identity ? previous : undefined,
        queryFn: async ({ signal }) => {
            const item = await request<Detail>(path, signal);
            if (!selection) return item;
            const view = await request<{ html: string; controls: ReaderControls }>(path, signal, { action: 'explore', selection });
            return { ...item, ...view };
        },
        retry: false,
        gcTime: 0,
        refetchInterval: 30000,
    });
    const [question, setQuestion] = useState('');
    const [email, setEmail] = useState('');
    const [origin, setOrigin] = useState('');
    const [permissions, setPermissions] = useState<GrantAction[]>([]);
    const refresh = () => client.invalidateQueries({ queryKey: key });
    const ask = useMutation({
        mutationFn: () => request(path, undefined, { action: 'ask', question, selection }),
        onSuccess: async () => {
            setQuestion('');
            await refresh();
        },
        onError: async () => {
            toast.error(t('askFailed'));
            await refresh();
        },
    });
    const delegate = useMutation({
        gcTime: 0,
        mutationFn: async (kind: ChildGrant['kind']) => {
            const result = await request<{ id: string; path: string; kind: ChildGrant['kind'] }>(path, undefined, {
                action: 'delegate',
                email: kind === 'member' ? email : undefined,
                origin: kind === 'embed' ? origin : undefined,
                permissions: permissions.filter(permission => kind === 'member' || permission === 'download'),
            });
            return {
                id: result.id,
                kind: result.kind,
                text:
                    result.kind === 'member'
                        ? new URL('/' + organization + '/reports/shared/' + result.id, window.location.origin).href
                        : shareCode({ id: result.id, kind: result.kind, dynamic: false }, result.path),
            };
        },
        onSuccess: async () => {
            setEmail('');
            setOrigin('');
            setPermissions([]);
            await refresh();
        },
        onError: async () => {
            toast.error(t('blocked'));
            await refresh();
        },
    });
    const withdraw = useMutation({
        mutationFn: (childId: string) => request(path, undefined, { action: 'withdraw', childId }),
        onSuccess: async (_, childId) => {
            if (childId === delegate.data?.id) delegate.reset();
            await refresh();
        },
        onError: async () => {
            toast.error(t('blocked'));
            await refresh();
        },
    });
    if (detail.isPending) return <DelayedLoader />;
    const item = enabled || !detail.data ? detail.data : { ...detail.data, controls: undefined, actions: [] as GrantAction[], editor: undefined };
    if (detail.isError || !item || (conversation && !item.actions.includes('ask')))
        return (
            <p role="alert">
                {t('expired')}{' '}
                {selection && (
                    <Button variant="outline" onClick={() => setSelection(undefined)}>
                        {t('reset')}
                    </Button>
                )}
            </p>
        );
    return (
        <>
            <div className="flex flex-wrap items-center gap-2">
                <h1 className="mr-auto text-xl font-semibold">{item.title}</h1>
                {item.documentId && item.actions.includes('subscribe') && (
                    <ReportSubscribeButton canDownload={item.actions.includes('download')} documentId={item.documentId} shareId={id} />
                )}
                {item.actions.includes('download') && (
                    <Button size="sm" variant="outline" nativeButton={false} render={<a href={path + '?download=1'} download />}>
                        {t('download')}
                    </Button>
                )}
                {item.actions.includes('ask') && <StartReaderWork shareId={id} selection={selection} resume={conversation} disabled={detail.isFetching} refresh={refresh} />}
                {item.actions.includes('ask') && !conversation && item.questions.length > 0 && (
                    <Button size="sm" nativeButton={false} render={<Link href={`/${organization}/work/shared/${id}`} />}>
                        {t('myWork')}
                    </Button>
                )}
            </div>
            {interactive && item.controls && (
                <ReaderControlFields
                    key={JSON.stringify(item.controls)}
                    controls={item.controls}
                    pending={detail.isFetching}
                    apply={value => setSelection(value.narrow || value.values ? value : undefined)}
                />
            )}
            {item.html && <iframe sandbox="" title={item.title} className="h-[60dvh] w-full rounded-md border" srcDoc={item.html} />}
            {item.entries?.map(({ role, text }, i) => (
                <section key={i} className="rounded-md border p-4 text-sm">
                    <h2 className="mb-2 font-medium">{t(role)}</h2>
                    <SharedText text={text} />
                </section>
            ))}
            {conversation && (
                <>
                    <p className="text-xs text-muted-foreground">{t('myHint')}</p>
                    {item.questions.map((turn, i) => (
                        <div key={i} className="space-y-2 text-sm whitespace-pre-wrap break-words">
                            <div className="rounded-md bg-muted p-3">
                                <SharedText text={turn.question} />
                            </div>
                            <SharedText text={turn.answer} />
                        </div>
                    ))}
                    <form
                        className="grid gap-2"
                        onSubmit={async e => {
                            e.preventDefault();
                            if (question.trim() && !ask.isPending && (await ai.confirm({ toast: true }))) ask.mutate();
                        }}
                    >
                        <Textarea
                            required
                            aria-label={t('question')}
                            placeholder={t('question')}
                            maxLength={3000}
                            disabled={ask.isPending || detail.isPlaceholderData}
                            value={question}
                            onChange={e => setQuestion(e.target.value)}
                        />
                        <Button className="justify-self-end" type="submit" disabled={!question.trim() || ask.isPending || detail.isPlaceholderData}>
                            {t('submit')}
                        </Button>
                    </form>
                </>
            )}
            {!conversation && canEdit && item.editor && <SharedEditor editor={item.editor} path={path} refresh={refresh} key={item.editor.draft ? 'saved' : 'initial'} />}
            {!conversation && (!!item.managed?.length || item.actions.some(action => ['delegate', 'external', 'embed'].includes(action))) && (
                <section className="grid gap-3 rounded-md border p-4 text-sm">
                    <h2 className="font-medium">{t('managed')}</h2>
                    <p className="text-muted-foreground text-xs">{t('managedHint')}</p>
                    <div className="flex flex-wrap items-center gap-2">
                        {(['ask', 'subscribe', 'download'] as const)
                            .filter(action => item.actions.includes(action) && (item.actions.includes('delegate') || action === 'download'))
                            .map(action => (
                                <label key={action} className="inline-flex items-center gap-1">
                                    <Checkbox
                                        checked={permissions.includes(action)}
                                        onCheckedChange={value => setPermissions(old => (value === true ? [...old, action] : old.filter(a => a !== action)))}
                                    />
                                    {t(action)}
                                </label>
                            ))}
                    </div>
                    {item.actions.includes('delegate') && (
                        <div className="flex flex-wrap gap-2">
                            <Input type="email" aria-label={p('email')} className="max-w-64" placeholder={p('email')} value={email} onChange={e => setEmail(e.target.value)} />
                            <Button size="sm" variant="outline" disabled={!email.trim() || delegate.isPending} onClick={() => delegate.mutate('member')}>
                                {t('delegate')}
                            </Button>
                        </div>
                    )}
                    {item.actions.includes('embed') && (
                        <div className="flex flex-wrap gap-2">
                            <Input
                                type="url"
                                aria-label={p('origin')}
                                className="max-w-64"
                                placeholder="https://portal.example.com"
                                value={origin}
                                onChange={e => setOrigin(e.target.value)}
                            />
                            <Button size="sm" variant="outline" disabled={!origin.trim() || delegate.isPending} onClick={() => delegate.mutate('embed')}>
                                {t('embed')}
                            </Button>
                        </div>
                    )}
                    {item.actions.includes('external') && (
                        <Button className="justify-self-start" size="sm" variant="outline" disabled={delegate.isPending} onClick={() => delegate.mutate('link')}>
                            {t('external')}
                        </Button>
                    )}
                    {delegate.data &&
                        (delegate.data.kind === 'embed' ? (
                            <EmbedCode value={delegate.data.text} />
                        ) : (
                            <Input aria-label={p('result')} readOnly value={delegate.data.text} onFocus={event => event.target.select()} />
                        ))}
                    {item.managed?.map(grant => (
                        <div key={grant.id} className="flex items-center justify-between gap-2 border-t pt-2 text-xs">
                            <p>
                                {p(grant.kind)} · {grant.email ?? grant.origin ?? p('expires', { date: new Date(grant.expiresAt).toLocaleString() })}
                            </p>
                            <Button size="sm" variant="ghost" disabled={withdraw.isPending} onClick={() => withdraw.mutate(grant.id)}>
                                {p('revoke')}
                            </Button>
                        </div>
                    ))}
                </section>
            )}
        </>
    );
}

export function SharedReportList({ schedules }: { schedules?: AutomationView }) {
    const { organization } = useParams<{ organization: string }>();
    const router = useRouter();
    const t = useTranslations('ReportGrant');
    const p = useTranslations('ReportPublish');
    const library = useTranslations('WorkDocuments.Library');
    const locale = useLocale();
    const [state, setState] = useQueryStates(sharedListParsers, { history: 'replace' });
    const access = useCurrentOrganizationAccess();
    const identity = access.isSuccess && access.data.permissions.report?.read ? access.data.userId : undefined;
    const query = useQuery({
        queryKey: ['shared-reader', organization, 'inbox', identity],
        enabled: !!identity,
        gcTime: 0,
        retry: false,
        queryFn: ({ signal }) => request<{ items: SharedItem[] }>('/api/shared-reader', signal),
        refetchInterval: 30000,
    });
    if (access.isPending) return <DelayedLoader />;
    if (!identity) return <p role="alert">{t('expired')}</p>;
    const items = query.data?.items.filter(item => state.kind === 'all' || item.kind === state.kind);
    return (
        <div className="space-y-4">
            <Select
                value={state.kind}
                onValueChange={kind => {
                    if (kind === 'all' || kind === 'report' || kind === 'work') void setState({ kind });
                }}
            >
                <SelectTrigger aria-label={t('sharedType')}>
                    <SelectValue />
                </SelectTrigger>
                <SelectContent>
                    <SelectItem value="all">{t('allTypes')}</SelectItem>
                    <SelectItem value="report">{t('report')}</SelectItem>
                    <SelectItem value="work">{t('work')}</SelectItem>
                </SelectContent>
            </Select>
            {query.isError ? (
                <div className="space-y-2">
                    <p role="alert">{t('sharedLoadFailed')}</p>
                    <Button variant="outline" size="sm" disabled={query.isFetching} onClick={() => void query.refetch()}>
                        {library('Retry')}
                    </Button>
                </div>
            ) : !items ? (
                <DelayedLoader />
            ) : !query.data?.items.length ? (
                <p className="text-muted-foreground">{t('noShares')}</p>
            ) : !items.length ? (
                <div className="space-y-2">
                    <p className="text-muted-foreground">{t('noSharedMatches')}</p>
                    <Button variant="outline" size="sm" onClick={() => void setState({ kind: null })}>
                        {library('ClearFilters')}
                    </Button>
                </div>
            ) : (
                items.map(item => (
                    <div key={item.id} className="flex flex-wrap items-center gap-2 border-b pb-4">
                        <Link
                            href={serializeSharedList(`/${organization}/reports/shared/${item.id}`, state)}
                            className="min-w-0 flex-1 hover:underline"
                            onNavigate={event => {
                                event.preventDefault();
                                void setState({}).then(() => router.push(serializeSharedList(`/${organization}/reports/shared/${item.id}`, state)));
                            }}
                        >
                            <h2 className="truncate font-medium">{item.title}</h2>
                            <p className="text-xs text-muted-foreground">
                                {t(item.kind)} {item.version ? '· v' + item.version : ''} · {p('expires', { date: new Date(item.expiresAt).toLocaleString(locale) })}
                            </p>
                        </Link>
                        {item.kind === 'report' && item.documentId && item.actions.includes('subscribe') && (
                            <ReportSubscribeButton schedules={schedules} canDownload={item.actions.includes('download')} shareId={item.id} documentId={item.documentId} />
                        )}
                    </div>
                ))
            )}
        </div>
    );
}

export function SharedLibrary({ shareId, conversation = false }: { shareId: string; conversation?: boolean }) {
    const { organization } = useParams<{ organization: string }>();
    const t = useTranslations('ReportGrant');
    const [state] = useQueryStates(sharedListParsers);
    const access = useCurrentOrganizationAccess();
    const identity = access.data?.userId;
    if (access.isPending) return <DelayedLoader />;
    if (!identity || access.isError) return <p role="alert">{t('expired')}</p>;
    return (
        <main className="mx-auto w-full max-w-5xl space-y-4 overflow-y-auto p-5">
            <Link className="text-sm text-muted-foreground hover:underline" href={serializeSharedList(`/${organization}/reports/shared`, state)}>
                ← {t('shared')}
            </Link>
            <SharedDetail id={shareId} conversation={conversation} identity={identity} key={JSON.stringify([organization, identity, shareId])} />
        </main>
    );
}
