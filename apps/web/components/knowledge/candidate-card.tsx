'use client';

import { useState } from 'react';
import type { Candidate } from '@dory/shared/types/knowledge-candidate';
import { Check, Copy, Pencil, Sparkles } from 'lucide-react';
import { useFormatter, useTranslations } from 'next-intl';
import { toast } from 'sonner';

import { Button } from '@/registry/new-york-v4/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/registry/new-york-v4/ui/select';
import { Textarea } from '@/registry/new-york-v4/ui/textarea';

import { useCandidateAccess, useCandidateChange } from './candidate-client';
import { CandidateMerge } from './candidate-merge';
import { useObjectModels, objectName } from './object-client';

function LinkModel({ connectionId, save, busy }: { connectionId: string; save: (knowledgeModelId: string) => void; busy: boolean }) {
    const models = useObjectModels(connectionId);
    const t = useTranslations('Experience');
    const m = useTranslations('Memory');
    const [selected, choose] = useState<string | null>(null);
    return (
        <div className="space-y-2">
            <p className="text-xs text-muted-foreground">{t('linkHint')}</p>
            <div className="flex flex-wrap gap-2">
                <Select value={selected} onValueChange={choose} disabled={busy || !models.data?.length}>
                    <SelectTrigger size="sm" className="max-w-full" aria-label={m('objectChoose')}>
                        <SelectValue placeholder={m('objectChoose')} />
                    </SelectTrigger>
                    <SelectContent>
                        {models.data?.map(model => (
                            <SelectItem key={model.id} value={model.id}>
                                {model.name}
                            </SelectItem>
                        ))}
                    </SelectContent>
                </Select>
                <Button size="sm" disabled={busy || !selected} onClick={() => selected && save(selected)}>
                    {t('associate')}
                </Button>
            </div>
            {models.isError && (
                <Button size="sm" variant="ghost" onClick={() => void models.refetch()}>
                    {t('retry')}
                </Button>
            )}
        </div>
    );
}

export function CandidateCard({ candidate, embedded = false }: { candidate: Candidate; embedded?: boolean }) {
    const t = useTranslations('Experience');
    const common = useTranslations('Common');
    const m = useTranslations('Memory');
    const format = useFormatter();
    const { member, canRead } = useCandidateAccess();
    const mutation = useCandidateChange(candidate);
    const [draft, edit] = useState<Pick<Candidate, 'text' | 'revision'> | null>(null);
    const [linking, link] = useState(false);
    const [merging, merge] = useState<Candidate | null>(null);
    const [copiedRevision, setCopied] = useState<number | null>(null);
    if (!canRead(candidate.connectionId)) return null;
    const busy = mutation.isPending;
    const outdated = draft !== null && draft.revision !== candidate.revision;
    const copied = copiedRevision === candidate.revision;
    const pending = candidate.scope === 'unassigned';
    const preference = candidate.kind === 'preference';
    const applied = preference && candidate.status === 'applied';
    const copy = async () => {
        try {
            await navigator.clipboard.writeText(candidate.text);
            setCopied(candidate.revision);
        } catch {
            toast.error(t('copyFailed'));
        }
    };
    const cancel = () => {
        edit(null);
        link(false);
        mutation.reset();
    };
    return (
        <section
            className={embedded ? 'min-w-0 space-y-2 py-3 text-sm' : 'my-2 min-w-0 space-y-2 rounded-lg border bg-card p-3 text-sm text-card-foreground'}
            data-testid="candidate"
        >
            {!embedded && (
                <div className="flex items-center gap-2 text-xs text-muted-foreground">
                    <Sparkles className="size-3.5" />
                    {t(preference ? 'preference' : 'title')} · {m('objectPrivate')}
                    {candidate.target?.database && <span className="min-w-0 break-all">{objectName(candidate.target)}</span>}
                </div>
            )}
            {draft !== null ? (
                <Textarea aria-label={t('text')} value={draft.text} onChange={event => edit({ ...draft, text: event.target.value })} disabled={busy} maxLength={2000} />
            ) : (
                <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{candidate.text}</p>
            )}
            {preference && !applied && <p className="text-xs text-muted-foreground">{t('applyHint')}</p>}
            {linking && candidate.connectionId && (
                <LinkModel
                    connectionId={candidate.connectionId}
                    busy={busy}
                    save={knowledgeModelId => mutation.mutate({ action: 'associate', knowledgeModelId }, { onSuccess: cancel })}
                />
            )}
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                    {t(candidate.origin)} · {format.dateTime(new Date(candidate.createdAt), { month: 'short', day: 'numeric' })}
                    {pending && <span className="rounded bg-muted px-1.5 py-0.5 text-foreground">{t('pending')}</span>}
                    {candidate.muted && <span>{t('muted')}</span>}
                </div>
                <div className="flex flex-wrap items-center gap-1">
                    {draft !== null || linking ? (
                        <>
                            <Button size="sm" variant="ghost" disabled={busy} onClick={cancel}>
                                {common('cancel')}
                            </Button>
                            {draft !== null && (
                                <Button
                                    size="sm"
                                    disabled={busy || outdated || !draft.text.trim() || draft.text.trim() === candidate.text}
                                    onClick={() => mutation.mutate({ action: 'edit', text: draft.text.trim() }, { onSuccess: cancel })}
                                >
                                    {common('save')}
                                </Button>
                            )}
                        </>
                    ) : (
                        <>
                            <Button variant="ghost" size="icon-sm" aria-label={common('edit')} disabled={busy} onClick={() => edit(candidate)}>
                                <Pencil />
                            </Button>
                            {!preference && (
                                <Button variant="ghost" size="icon-sm" aria-label={copied ? t('copied') : t('copy')} onClick={copy}>
                                    {copied ? <Check /> : <Copy />}
                                </Button>
                            )}
                            {preference && !applied && (
                                <Button size="sm" disabled={busy} onClick={() => mutation.mutate({ action: 'apply' })}>
                                    {t('apply')}
                                </Button>
                            )}
                            {pending && candidate.connectionId && member?.permissions.knowledge.read && (
                                <Button variant="outline" size="sm" disabled={busy} onClick={() => link(true)}>
                                    {t('associate')}
                                </Button>
                            )}
                            {candidate.target && member?.permissions.knowledge.write && (
                                <Button variant="outline" size="sm" disabled={busy} onClick={() => merge(candidate)}>
                                    {t('merge')}
                                </Button>
                            )}
                            <Button variant="ghost" size="sm" disabled={busy} onClick={() => mutation.mutate({ action: applied ? 'remove' : 'ignore' })}>
                                {applied ? common('delete') : m('ignore')}
                            </Button>
                        </>
                    )}
                </div>
            </div>
            {merging && member?.permissions.knowledge.write && <CandidateMerge candidate={merging} close={() => merge(null)} />}
            {(mutation.error || outdated) && (
                <p role="alert" className="text-xs text-destructive">
                    {t('failed')}
                </p>
            )}
        </section>
    );
}
