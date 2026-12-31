'use client';

import { useState } from 'react';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Checkbox } from '@/registry/new-york-v4/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/registry/new-york-v4/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/registry/new-york-v4/ui/select';
import { Textarea } from '@/registry/new-york-v4/ui/textarea';
import type { KnowledgeInspectionStatus } from '@dory/shared/types/knowledge-document-draft';
import { useMutation, useQueries, useQueryClient } from '@tanstack/react-query';
import { Database, LoaderCircle } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';

import { executeActionClient } from '@/lib/actions/client';
import { useCurrentOrganizationAccess } from '../components/organization-context';

type Props = { organizationId: string; knowledgeModelId: string; sources: { name: string; connectionId: string }[] };
type Preview = { checkedAt: string; expectedRevision: number; contentText: string; sourceId: string; connectionId: string };

export function StructureChecks({ organizationId, knowledgeModelId, sources }: Props) {
    const t = useTranslations('Knowledge.Structure');
    const label = useTranslations('KnowledgeProposal');
    const client = useQueryClient();
    const userId = useCurrentOrganizationAccess().data?.userId;
    const [open, setOpen] = useState(false);
    const [selected, setSelected] = useState('');
    const [draft, setDraft] = useState<Preview | null>(null);
    const key = ['knowledge-structure', organizationId, knowledgeModelId] as const;
    const active = Math.max(
        0,
        sources.findIndex(s => s.connectionId === selected),
    );
    const links = useQueries({
        // Desktop permits four simultaneous private requests. Large bases check additional sources on selection.
        queries: sources.map(({ connectionId }, index) => ({
            enabled: open && (sources.length <= 3 || index === active),
            meta: { silentError: true },
            queryKey: [...key, connectionId],
            queryFn: ({ signal }: { signal: AbortSignal }) =>
                executeActionClient<KnowledgeInspectionStatus>('knowledge.inspectSchema', { knowledgeModelId, connectionId }, { organizationId, signal }),
            retry: false,
            staleTime: 60_000,
            refetchInterval: (query: { state: { data?: KnowledgeInspectionStatus } }) => (query.state.data?.state === 'checking' ? 2500 : open && !draft ? 60_000 : false),
        })),
    });
    const firstChanged = links.findIndex(q => q.data?.changes?.length);
    const { connectionId } = sources[active];
    const binding = { knowledgeModelId, connectionId };
    const query = links[active];
    const status = query.data;
    const busy = query.isFetching || status?.state === 'checking';
    const check = useMutation({
        mutationFn: () =>
            executeActionClient<KnowledgeInspectionStatus & { missingObjectKeys?: string[] }>('knowledge.inspectSchema', { ...binding, manual: true }, { organizationId }),
        onSuccess: ({ missingObjectKeys, ...data }) => {
            client.setQueryData([...key, data.connectionId], data);
            if (userId && missingObjectKeys) client.setQueryData(['dictionary-missing', organizationId, userId, knowledgeModelId, data.connectionId], missingObjectKeys);
        },
    });
    const schedule = useMutation({
        mutationFn: (daily: boolean) => executeActionClient('knowledge.scheduleSchema', { ...binding, daily }, { organizationId }),
        onSuccess: () => client.invalidateQueries({ queryKey: key }),
    });
    const preview = useMutation({
        mutationFn: async (sourceId: string) => ({
            ...(await executeActionClient<Omit<Preview, 'sourceId' | 'connectionId'>>('knowledge.previewSchema', { ...binding, sourceId }, { organizationId })),
            sourceId,
            connectionId,
        }),
        onSuccess: setDraft,
    });
    const save = useMutation({
        mutationFn: (proposal: Preview) => executeActionClient('knowledge.applySchema', { knowledgeModelId, ...proposal }, { organizationId }),
        onSuccess: async () => {
            setDraft(null);
            toast.success(t('Saved'));
            await Promise.all([
                client.invalidateQueries({ queryKey: key }),
                client.invalidateQueries({ queryKey: ['knowledge-model', knowledgeModelId] }),
                client.invalidateQueries({ queryKey: ['knowledge-directory-search', organizationId] }),
            ]);
        },
    });
    function reset() {
        setDraft(null);
        check.reset();
        schedule.reset();
        save.reset();
        preview.reset();
    }
    const pending = check.isPending || schedule.isPending || save.isPending || preview.isPending;
    return (
        <>
            <Button
                variant="outline"
                size="sm"
                title={t('Title')}
                aria-label={t('Title')}
                onClick={() => {
                    setSelected(sources[Math.max(firstChanged, 0)].connectionId);
                    setOpen(true);
                }}
            >
                <Database />
                <span className="hidden lg:inline">{t('Title')}</span>
                {firstChanged >= 0 && <span className="rounded-full bg-primary px-1.5 text-xs text-primary-foreground">{links.filter(q => q.data?.changes?.length).length}</span>}
            </Button>
            <Dialog
                open={open}
                onOpenChange={value => {
                    if (!pending) {
                        setOpen(value);
                        reset();
                    }
                }}
            >
                <DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-2xl">
                    <DialogHeader>
                        <DialogTitle>{draft ? label('preview') : t('Title')}</DialogTitle>
                        <DialogDescription>{draft ? t('EditHint') : t('Hint')}</DialogDescription>
                    </DialogHeader>
                    {draft ? (
                        <>
                            <Textarea
                                className="min-h-80 font-mono"
                                aria-label={label('body')}
                                value={draft.contentText}
                                onChange={e => setDraft({ ...draft, contentText: e.target.value })}
                            />
                            {save.isError && (
                                <p role="alert" className="text-sm text-destructive">
                                    {label('changed')}
                                </p>
                            )}
                            <DialogFooter>
                                <Button
                                    variant="outline"
                                    disabled={pending}
                                    onClick={() => {
                                        reset();
                                        void query.refetch();
                                    }}
                                >
                                    {label('cancel')}
                                </Button>
                                <Button disabled={pending || !draft.contentText.trim() || connectionId !== draft.connectionId} onClick={() => save.mutate(draft)}>
                                    {label('confirmUpdate')}
                                </Button>
                            </DialogFooter>
                        </>
                    ) : (
                        <>
                            <div className="flex gap-2">
                                <Select
                                    value={connectionId}
                                    disabled={pending}
                                    onValueChange={value => {
                                        if (value === null) return;
                                        reset();
                                        setSelected(value);
                                    }}
                                >
                                    <SelectTrigger className="min-w-0 flex-1" aria-label={t('Source')}>
                                        <SelectValue />
                                    </SelectTrigger>
                                    <SelectContent>
                                        {sources.map((s, i) => (
                                            <SelectItem key={s.connectionId} value={s.connectionId}>
                                                {s.name}
                                                {links[i].data?.changes?.length ? ' · ' + t('Changes') : ''}
                                            </SelectItem>
                                        ))}
                                    </SelectContent>
                                </Select>
                                <Button
                                    variant="outline"
                                    disabled={busy || pending}
                                    onClick={() => {
                                        reset();
                                        check.mutate();
                                    }}
                                >
                                    {(busy || check.isPending) && <LoaderCircle className="animate-spin" />}
                                    {t('Check')}
                                </Button>
                            </div>
                            <label className="flex items-center gap-2 text-sm">
                                <Checkbox checked={!!status?.daily} disabled={!status || busy || pending} onCheckedChange={value => schedule.mutate(value === true)} />
                                {t('Daily')}
                            </label>
                            <div className="text-sm text-muted-foreground" aria-live="polite">
                                {query.isError || check.isError || schedule.isError
                                    ? t('unavailable')
                                    : busy || check.isPending
                                      ? t('checking')
                                      : status?.state && (status.state !== 'ready' || !status.changes.length) && t(status.state)}
                                {status?.checkedAt && <div>{new Date(status.checkedAt).toLocaleString()}</div>}
                            </div>
                            {!query.isError &&
                                !check.isError &&
                                !schedule.isError &&
                                status?.changes?.map(({ sourceId, fileName, fields }) => (
                                    <section key={sourceId ?? 'baseline'} className="space-y-2 rounded-md border p-3 text-sm">
                                        <h3 className="font-medium">{fileName ?? t('Changes')}</h3>
                                        <ul className="max-h-52 space-y-1 overflow-y-auto">
                                            {fields.map((field, i) => (
                                                <li key={i} className="break-words">
                                                    <span className="me-2 text-muted-foreground">{t(field.kind)}</span>
                                                    <code>{[field.database, field.table, field.field].filter(Boolean).join('.')}</code>{' '}
                                                    {[field.before, field.after].filter(Boolean).join(' → ')}
                                                </li>
                                            ))}
                                        </ul>
                                        {sourceId && fields.some(f => f.kind !== 'unknown') && (
                                            <Button size="sm" variant="secondary" disabled={pending || busy} onClick={() => preview.mutate(sourceId)}>
                                                {label('preview')}
                                            </Button>
                                        )}
                                    </section>
                                ))}
                            {preview.isError && (
                                <p role="alert" className="text-sm text-destructive">
                                    {label('changed')}
                                </p>
                            )}
                        </>
                    )}
                </DialogContent>
            </Dialog>
        </>
    );
}
