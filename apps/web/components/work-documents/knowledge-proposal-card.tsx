'use client';

import { SmartCodeBlock } from '@/components/@dory/ui/code-block/code-block';
import { MemorySuggestionCard } from '@/components/knowledge/memory-suggestion';
import type { KnowledgeProposal, ProposalResponse, ProposalReview, ProposalPreview, ProposalReceipt } from '@dory/shared/types/knowledge-proposal';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BookOpen, Check, Loader2 } from 'lucide-react';
import { ChatLink } from '@/components/work-documents/chat-link';
import { useParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { useOrganizationId } from '@/app/(app)/[organization]/components/organization-context';
import { AiSetupNotice } from '@/components/ai-setup-notice';
import { executeActionClient } from '@/lib/actions/client';
import { Button, buttonVariants } from '@/registry/new-york-v4/ui/button';
import { Checkbox } from '@/registry/new-york-v4/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/registry/new-york-v4/ui/dialog';
import { Input } from '@/registry/new-york-v4/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/registry/new-york-v4/ui/select';
import { Textarea } from '@/registry/new-york-v4/ui/textarea';

type Props = { messageId: string; chatId: string; handoffId: string };
const isStatus = (error: unknown, status: number) => error instanceof Error && 'status' in error && error.status === status;
type CardProps = { proposal: KnowledgeProposal; canWrite: boolean; refresh: () => void };
function versionLink(organization: string, receipt: ProposalReceipt) {
    return (
        '/' +
        encodeURIComponent(organization) +
        '/knowledge/' +
        encodeURIComponent(receipt.knowledgeModelId) +
        '?tab=documents&file=' +
        encodeURIComponent(receipt.sourceId) +
        '&sourceVersion=' +
        receipt.revision
    );
}

export function KnowledgeProposalCard(input: Props) {
    const t = useTranslations('KnowledgeProposal');
    const organizationId = useOrganizationId();
    const request = useQuery({
        queryKey: ['knowledge-proposal', organizationId, input.chatId, input.messageId, input.handoffId],
        queryFn: ({ signal }) => executeActionClient<ProposalResponse>('knowledge.getProposal', input, { organizationId, signal }),
        retry: (count, error) => count < 2 && !isStatus(error, 403),
        refetchInterval: query => {
            const status = query.state.data?.status;
            if (!status || query.state.dataUpdateCount > 90) return false;
            return status === 'waiting' || status === 'running' || status === 'queued' ? 2000 : false;
        },
    });
    const refresh = () => {
        void request.refetch();
    };
    const retry = useMutation({ mutationFn: () => executeActionClient('knowledge.retryProposal', input, { organizationId }), onSuccess: refresh });
    const data = request.data;
    if (request.isError) {
        if (isStatus(request.error, 403)) return null;
        return (
            <Button size="sm" variant="ghost" onClick={refresh}>
                {t('reload')}
            </Button>
        );
    }
    if (!data || data.status === 'skipped' || data.status === 'waiting') return null;
    if (data.status === 'failed')
        return (
            <div className="my-2 space-y-2 text-sm">
                {data.error === 'WORK_MODEL_UNAVAILABLE' && <AiSetupNotice />}
                <p className="text-muted-foreground">{data.error === 'AUTH_REQUIRED' ? t('auth') : t('failed')}</p>
                <Button size="sm" variant="outline" disabled={retry.isPending} onClick={() => retry.mutate()}>
                    {t('retry')}
                </Button>
                {retry.error && <p role="alert">{t('unavailable')}</p>}
            </div>
        );
    if (data.status !== 'ready')
        return (
            <div role="status" className="my-2 flex items-center gap-2 text-xs text-muted-foreground">
                <Loader2 className="size-3 animate-spin" />
                {t('generating')}
                <Button variant="link" size="sm" onClick={refresh}>
                    {t('refresh')}
                </Button>
            </div>
        );
    return data.proposals.map(proposal => <Proposal key={proposal.id} proposal={proposal} refresh={refresh} canWrite={data.canWrite} />);
}

function Proposal({ proposal, canWrite, refresh }: CardProps) {
    const { payload, receipt } = proposal;
    const t = useTranslations('KnowledgeProposal');
    const { organization } = useParams<{ organization: string }>();
    const organizationId = useOrganizationId();
    const [open, setOpen] = useState(false);
    const dismiss = useMutation({ mutationFn: () => executeActionClient('knowledge.dismissProposal', { id: proposal.id }, { organizationId }), onSuccess: refresh });
    if (receipt)
        return (
            <ChatLink className="my-3 inline-flex items-center gap-1.5 text-sm font-medium text-primary hover:underline" href={versionLink(organization, receipt)}>
                <Check className="size-4" />
                {t('saved', { title: payload.title, version: receipt.revision })}
            </ChatLink>
        );
    if (proposal.status !== 'pending') return null;
    return (
        <section data-testid="knowledge-proposal" className="my-3 min-w-0 space-y-2 rounded-lg border bg-card p-4 text-left text-sm text-card-foreground [overflow-wrap:anywhere]">
            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                <BookOpen className="size-4 text-primary" />
                {t(payload.kind)} · {t('private')}
                {payload.inferred && <span className="rounded bg-muted px-1.5 py-0.5">{t('inferred')}</span>}
            </div>
            <h4 className="font-medium">{payload.title}</h4>
            <p className="leading-6">{payload.definition}</p>
            {payload.conditions && <p>{payload.conditions}</p>}
            {payload.exceptions && <p>{payload.exceptions}</p>}
            <p className="text-xs leading-5 text-muted-foreground">
                {payload.basis} · {payload.fields.join(', ')}
            </p>
            <div className="flex flex-wrap items-center gap-2">
                <MemorySuggestionCard
                    source="proposal"
                    suggestion={{
                        key: proposal.id,
                        revision: null,
                        connectionId: proposal.connectionId,
                        text: [payload.definition, payload.conditions, payload.exceptions].filter(Boolean).join('\n\n'),
                    }}
                />
                {canWrite ? (
                    <Button size="sm" onClick={() => setOpen(true)}>
                        {t('review')}
                    </Button>
                ) : (
                    <span className="text-xs text-muted-foreground">{t('readonly')}</span>
                )}
                <Button size="sm" variant="ghost" disabled={dismiss.isPending} onClick={() => dismiss.mutate()}>
                    {t('ignore')}
                </Button>
            </div>
            {dismiss.error && <p role="alert">{t('unavailable')}</p>}
            {open && <Review proposal={proposal} refresh={refresh} close={() => setOpen(false)} />}
        </section>
    );
}

function Review({ proposal, refresh, close }: { proposal: KnowledgeProposal; refresh: () => void; close: () => void }) {
    const { payload, targets } = proposal;
    const t = useTranslations('KnowledgeProposal');
    const client = useQueryClient();
    const organizationId = useOrganizationId();
    const { organization } = useParams<{ organization: string }>();
    const initial: ProposalReview = {
        id: proposal.id,
        knowledgeModelId: targets.length === 1 ? targets[0].id : '',
        includeSql: false,
        fileName: payload.title.replace(/[\\/]/g, '-').replace(/\.md$/i, '') + '.md',
        contentText: [payload.definition, payload.conditions, payload.exceptions].filter(Boolean).join('\n\n'),
    };
    const [draft, setDraft] = useState(initial);
    const [original, setOriginal] = useState(initial);
    const [name, setName] = useState('');
    const [proof, setProof] = useState<{ preview: ProposalPreview; requestId: string } | null>(null);
    const updated = (patch: Partial<ProposalReview>) => {
        setDraft(old => ({ ...old, ...patch }));
        setProof(null);
    };
    const preview = useMutation({
        mutationFn: (next: ProposalReview) => executeActionClient<ProposalPreview>('knowledge.previewProposal', next, { organizationId }),
        onSuccess: (result, next) => {
            if (next.sourceId && next.sourceId !== draft.sourceId && result.previousText !== null) {
                setOriginal(draft);
                const match = result.candidates.find(c => c.id === next.sourceId);
                const before = result.previousText;
                const replace =
                    match?.relation === 'conflict' && match.excerpt && before.indexOf(match.excerpt) === before.lastIndexOf(match.excerpt) && before.includes(match.excerpt);
                updated({ ...next, contentText: replace ? before.replace(match.excerpt, () => draft.contentText) : before + '\n\n' + draft.contentText });
            } else setProof({ preview: result, requestId: crypto.randomUUID() });
        },
    });
    const create = useMutation({
        mutationFn: () => executeActionClient<{ id: string }>('knowledge.create', { name: name.trim(), connectionIds: [proposal.connectionId] }, { organizationId }),
        onSuccess: model => {
            updated({ knowledgeModelId: model.id });
            refresh();
            void client.invalidateQueries({ queryKey: ['knowledge-models'] });
        },
    });
    const save = useMutation({
        mutationFn: async () => {
            if (!proof) throw new Error('Missing preview');
            return executeActionClient<ProposalReceipt>(
                'knowledge.confirmProposal',
                { ...draft, token: proof.preview.token, expectedRevision: proof.preview.expectedRevision, requestId: proof.requestId },
                { organizationId },
            );
        },
        onSuccess: value => {
            void client.invalidateQueries({ queryKey: ['knowledge-model', value.knowledgeModelId] });
            void client.invalidateQueries({ queryKey: ['knowledge-models'] });
            close();
            refresh();
        },
        onError: error => {
            if (isStatus(error, 409)) setProof(null);
            refresh();
        },
    });
    const busy = preview.isPending || save.isPending || create.isPending;
    const review = proof?.preview;
    const target = targets.find(m => m.id === draft.knowledgeModelId);
    return (
        <Dialog
            open
            onOpenChange={value => {
                if (!value && !busy) close();
            }}
        >
            <DialogContent className="max-h-[88dvh] overflow-y-auto sm:max-w-2xl">
                <DialogHeader>
                    <DialogTitle>{t('review')}</DialogTitle>
                    <DialogDescription>{t('scope', { source: proposal.connectionName })}</DialogDescription>
                </DialogHeader>
                <fieldset disabled={busy} className="min-w-0 space-y-4 text-sm">
                    {!targets.length ? (
                        <div className="space-y-2 rounded-md border p-3">
                            <p>{t('noTarget')}</p>
                            {proposal.canCreate && (
                                <div className="flex gap-2">
                                    <Input value={name} placeholder={t('modelName')} aria-label={t('modelName')} onChange={e => setName(e.target.value)} maxLength={160} />
                                    <Button variant="outline" disabled={!name.trim()} onClick={() => create.mutate()}>
                                        {t('create')}
                                    </Button>
                                </div>
                            )}
                            <ChatLink href={'/' + encodeURIComponent(organization) + '/knowledge'} className={buttonVariants({ variant: 'link', size: 'sm' })}>
                                {t('manage')}
                            </ChatLink>
                            <Button variant="ghost" size="sm" onClick={refresh}>
                                {t('refresh')}
                            </Button>
                        </div>
                    ) : (
                        <div className="space-y-1.5">
                            <span>{t('target')}</span>
                            <Select
                                value={target?.id ?? ''}
                                disabled={busy}
                                onValueChange={knowledgeModelId =>
                                    knowledgeModelId !== null && updated({ ...(draft.sourceId ? original : draft), sourceId: undefined, knowledgeModelId })
                                }
                            >
                                <SelectTrigger className="w-full" aria-label={t('target')}>
                                    <SelectValue placeholder={t('choose')} />
                                </SelectTrigger>
                                <SelectContent>
                                    {targets.map(model => (
                                        <SelectItem key={model.id} value={model.id}>
                                            {model.name}
                                        </SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                        </div>
                    )}
                    <label className="block space-y-1.5">
                        {t('file')}
                        <Input value={draft.fileName} readOnly={!!draft.sourceId} maxLength={240} onChange={e => updated({ fileName: e.target.value })} />
                    </label>
                    {draft.sourceId && (
                        <Button size="sm" variant="outline" onClick={() => updated({ ...original, sourceId: undefined })}>
                            {t('separate')}
                        </Button>
                    )}
                    {review?.previousText && (
                        <div className="space-y-1">
                            <p className="text-xs text-muted-foreground">{t('before', { version: review.expectedRevision ?? 0 })}</p>
                            <SmartCodeBlock value={review.previousText} type="markdown" maxHeightClassName="max-h-44" />
                        </div>
                    )}
                    <label className="block space-y-1.5">
                        {t('body')}
                        <Textarea className="min-h-32 max-h-64" value={draft.contentText} maxLength={60000} onChange={e => updated({ contentText: e.target.value })} />
                    </label>
                    <label className="flex items-center gap-2">
                        <Checkbox checked={draft.includeSql} disabled={busy || !proposal.canIncludeSql} onCheckedChange={checked => updated({ includeSql: checked === true })} />
                        {t('includeSql')}
                    </label>
                    <p className="text-xs text-muted-foreground">{!proposal.canIncludeSql ? t('unsafe') : draft.includeSql ? t('frozen') : t('noSql')}</p>
                    {review?.sql && <SmartCodeBlock value={review.sql} type="sql" maxHeightClassName="max-h-52" />}
                    {review && !draft.sourceId && review.candidates.length > 0 && (
                        <div className="space-y-2">
                            <p className="font-medium">{t('similar')}</p>
                            {review.candidates.map(c => (
                                <div className="space-y-1 rounded-md border p-3" key={c.id}>
                                    <p className="break-all text-xs font-medium">
                                        {t(c.relation)} · {c.fileName}
                                        {c.revision ? ' · v' + c.revision : ''}
                                    </p>
                                    <p className="line-clamp-4 whitespace-pre-wrap text-xs text-muted-foreground">{c.excerpt}</p>
                                    <div className="flex flex-wrap gap-2">
                                        <ChatLink
                                            href={
                                                c.revision
                                                    ? versionLink(organization, { knowledgeModelId: draft.knowledgeModelId, sourceId: c.id, revision: c.revision })
                                                    : '/' +
                                                      encodeURIComponent(organization) +
                                                      '/knowledge/' +
                                                      encodeURIComponent(draft.knowledgeModelId) +
                                                      '?tab=documents&file=' +
                                                      encodeURIComponent(c.id)
                                            }
                                            className={buttonVariants({ variant: 'link', size: 'sm' })}
                                        >
                                            {t('open')}
                                        </ChatLink>
                                        {c.editable && c.relation !== 'duplicate' && (
                                            <Button size="sm" variant="outline" onClick={() => preview.mutate({ ...draft, sourceId: c.id, fileName: c.fileName })}>
                                                {t('update')}
                                            </Button>
                                        )}
                                    </div>
                                </div>
                            ))}
                        </div>
                    )}
                    {review?.duplicateId && <p role="alert">{t('duplicateNotice')}</p>}
                    {create.error && <p role="alert">{t('unavailable')}</p>}
                    {preview.error && <p role="alert">{isStatus(preview.error, 409) ? t('changed') : t('invalid')}</p>}
                    {save.error && <p role="alert">{isStatus(save.error, 409) ? t('changed') : t('saveFailed')}</p>}
                    <div className="flex justify-end gap-2">
                        <Button variant="outline" onClick={close}>
                            {t('cancel')}
                        </Button>
                        {review ? (
                            <Button disabled={!target || !review.token} onClick={() => save.mutate()}>
                                {draft.sourceId ? t('confirmUpdate') : t('confirmNew')}
                            </Button>
                        ) : (
                            <Button
                                disabled={!target || !draft.fileName.trim() || !draft.contentText.trim()}
                                onClick={() => {
                                    save.reset();
                                    preview.mutate(draft);
                                }}
                            >
                                {t('preview')}
                            </Button>
                        )}
                    </div>
                </fieldset>
            </DialogContent>
        </Dialog>
    );
}
