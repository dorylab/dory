'use client';

import { useState } from 'react';
import { newEntityId } from '@dory/shared/id';
import type { Candidate } from '@dory/shared/types/knowledge-candidate';
import type { MergePreview, MergeReceipt, MergeSelection, MergeTarget } from '@dory/shared/types/knowledge-candidate-merge';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';

import { executeActionClient } from '@/lib/actions/client';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/registry/new-york-v4/ui/dialog';
import { Input } from '@/registry/new-york-v4/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/registry/new-york-v4/ui/select';
import { SqlDiff } from '@/components/work-documents/sql-diff';

import { refreshCandidates, useCandidateAccess } from './candidate-client';
import { MarkdownField } from './markdown-field';
import { privateOptions } from './memory-client';
import { objectName } from './object-client';

const previewOptions = { ...privateOptions, staleTime: Infinity, refetchOnWindowFocus: false, refetchOnReconnect: false, refetchOnMount: false };
const newFile = '__new__';

export function CandidateMerge({ candidate, close }: { candidate: Candidate; close: () => void }) {
    const t = useTranslations('Experience');
    const m = useTranslations('Memory');
    const common = useTranslations('Common');
    const cache = useQueryClient();
    const { identity, organizationId, member } = useCandidateAccess();
    const { id, revision } = candidate;
    const ref = { id, revision };
    const initial = candidate.knowledgeModelId ?? candidate.sourceModelId;
    const [targetId, chooseTarget] = useState(initial);
    const [docId, chooseDocument] = useState<string | null>(null);
    const [file, setFile] = useState('');
    const [name, previewName] = useState('');
    const [draft, edit] = useState<string | null>(null);
    const [previous, keep] = useState<string | null>(null);
    const [requestId, setRequestId] = useState(newEntityId);
    const targets = useQuery({
        ...previewOptions,
        queryKey: [...identity, 'merge-targets', ref],
        queryFn: ({ signal }) => executeActionClient<MergeTarget[]>('knowledge.candidateTargets', ref, { signal, organizationId }),
    });
    const target = targets.data?.find(item => item.id === targetId);
    const docs = target?.documents ?? [];
    const isObject = candidate.kind === 'object';
    const chosen = docId ?? (docs.length === 1 ? docs[0].id : !docs.length ? newFile : null);
    const doc = docs.find(item => item.id === chosen);
    const creating = chosen === newFile && !isObject;
    const valid = /^[^/\\]+\.(md|markdown)$/iu.test(file.trim()) && !/^rules\.md$/i.test(file.trim());
    const selection: MergeSelection = { ...ref, knowledgeModelId: target?.id ?? '', sourceId: doc?.id ?? null, fileName: isObject ? '' : (doc?.fileName ?? name) };
    const ready = !!target && (isObject || !!doc || (creating && !!name && name === file.trim()));
    const preview = useQuery({
        ...previewOptions,
        queryKey: [...identity, 'merge-preview', selection],
        enabled: ready,
        queryFn: ({ signal }) => executeActionClient<MergePreview>('knowledge.previewCandidateMerge', selection, { organizationId, signal }),
    });
    // A failed refresh should leave the last comparison and the user's draft readable.
    const data = ready ? preview.data : null;
    const text = draft ?? data?.contentText ?? '';
    const dirty = draft !== null && draft !== data?.contentText;
    const discard = () => !dirty || window.confirm(m('discard'));
    const save = useMutation({
        ...privateOptions,
        mutationFn: () => {
            if (!data || !target || !text.trim()) throw new Error('Missing document preview');
            const { expectedRevision, token } = data;
            return executeActionClient<MergeReceipt>(
                'knowledge.confirmCandidateMerge',
                { ...selection, token, expectedRevision, contentText: text, requestId },
                { organizationId },
            );
        },
        onSuccess: async receipt => {
            toast.success(t('saved', { name: target?.name ?? '' }));
            close();
            await Promise.all([
                refreshCandidates(cache, organizationId, member?.userId),
                ...[
                    ['knowledge-model', receipt.knowledgeModelId],
                    ['knowledge-models'],
                    ['knowledge-directory-search'],
                    ['knowledge-objects', organizationId, member?.userId, candidate.connectionId],
                ].map(queryKey => cache.invalidateQueries({ queryKey })),
            ]);
        },
    });
    const stale = save.error && 'status' in save.error && save.error.status === 409;
    const reset = () => {
        save.reset();
        edit(null);
        keep(null);
        setFile('');
        previewName('');
        setRequestId(newEntityId());
    };
    const refresh = async () => {
        const fresh = await preview.refetch();
        if (fresh.isSuccess) {
            keep(text);
            edit(null);
            save.reset();
            setRequestId(newEntityId());
        }
    };
    const cancel = () => {
        if (!save.isPending && discard()) close();
    };
    return (
        <Dialog
            open
            onOpenChange={open => {
                if (!open) cancel();
            }}
        >
            <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-3xl">
                <DialogHeader>
                    <DialogTitle>{t('merge')}</DialogTitle>
                    <DialogDescription className="whitespace-pre-wrap [overflow-wrap:anywhere]">{candidate.text}</DialogDescription>
                </DialogHeader>
                {targets.isPending ? (
                    <p role="status">{common('loading')}</p>
                ) : targets.isError ? (
                    <p role="alert">{t('docError')}</p>
                ) : !targets.data.length ? (
                    <p role="status">{t('noTarget')}</p>
                ) : (
                    <div className="space-y-4 text-sm">
                        <div className="flex flex-wrap gap-3">
                            <label className="grid min-w-0 flex-1 basis-52 gap-1.5">
                                {t('target')}
                                <Select
                                    value={target?.id ?? null}
                                    disabled={save.isPending}
                                    onValueChange={value => {
                                        if (!value || value === targetId || !discard()) return;
                                        reset();
                                        chooseTarget(value);
                                        chooseDocument(null);
                                    }}
                                >
                                    <SelectTrigger aria-label={t('target')} className="w-full min-w-0">
                                        <SelectValue placeholder={m('objectChoose')} />
                                    </SelectTrigger>
                                    <SelectContent>
                                        {targets.data.map(item => (
                                            <SelectItem key={item.id} value={item.id}>
                                                {item.name}
                                            </SelectItem>
                                        ))}
                                    </SelectContent>
                                </Select>
                            </label>
                            {target && !isObject && docs.length > 0 && (
                                <label className="grid min-w-0 flex-1 basis-52 gap-1.5">
                                    {t('doc')}
                                    <Select
                                        value={chosen}
                                        disabled={save.isPending}
                                        onValueChange={value => {
                                            if (!value || value === chosen || !discard()) return;
                                            reset();
                                            chooseDocument(value);
                                        }}
                                    >
                                        <SelectTrigger aria-label={t('doc')} className="w-full min-w-0">
                                            <SelectValue placeholder={t('doc')} />
                                        </SelectTrigger>
                                        <SelectContent>
                                            {docs.map(item => (
                                                <SelectItem key={item.id} value={item.id}>
                                                    {item.path || item.fileName}
                                                </SelectItem>
                                            ))}
                                            <SelectItem value={newFile}>{t('newDoc')}</SelectItem>
                                        </SelectContent>
                                    </Select>
                                </label>
                            )}
                        </div>
                        {target && creating && (
                            <div className="flex flex-wrap items-end gap-2">
                                <label className="grid flex-1 gap-1.5">
                                    {t('file')}
                                    <Input
                                        value={file}
                                        maxLength={240}
                                        disabled={save.isPending}
                                        onChange={event => {
                                            if (name && !discard()) return;
                                            setFile(event.target.value);
                                            previewName('');
                                            edit(null);
                                            keep(null);
                                            save.reset();
                                            setRequestId(newEntityId());
                                        }}
                                    />
                                </label>
                                <Button variant="outline" disabled={!valid || preview.isFetching || ready || save.isPending} onClick={() => previewName(file.trim())}>
                                    {t('preview')}
                                </Button>
                            </div>
                        )}
                        {target && (
                            <div className="space-y-1 break-words text-xs text-muted-foreground">
                                {isObject && candidate.target && (
                                    <p>
                                        {t('objectDoc')} · {doc?.path || objectName(candidate.target)}
                                    </p>
                                )}
                                <p>{m('audience', { name: target.name })}</p>
                                {(target.sharedEntry || data?.sharedEntry) && <p className="font-medium text-foreground">{t('newShared')}</p>}
                            </div>
                        )}
                        {preview.isFetching && (
                            <div className="flex items-center gap-2" role="status">
                                <Loader2 className="size-4 animate-spin" />
                                {t('running')}
                            </div>
                        )}
                        {preview.isError && (
                            <div role="alert">
                                {t('docError')}{' '}
                                <Button variant="link" size="sm" onClick={() => void (stale ? refresh() : preview.refetch())}>
                                    {t('retry')}
                                </Button>
                            </div>
                        )}
                        {data && (
                            <>
                                {data.manual && (
                                    <p role="status" className="rounded-md bg-muted p-2">
                                        {t('manual')}
                                    </p>
                                )}
                                {data.conflict && (
                                    <p role="alert" className="text-destructive">
                                        {t('conflict')}
                                    </p>
                                )}
                                {data.previousText && (
                                    <div className="space-y-1">
                                        <h4 className="font-medium">{t('original')}</h4>
                                        <pre className="max-h-44 overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted p-3 text-xs">{data.previousText}</pre>
                                    </div>
                                )}
                                {previous !== null && (
                                    <details>
                                        <summary>{t('prior')}</summary>
                                        <pre className="max-h-44 overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted p-3 text-xs">{previous}</pre>
                                    </details>
                                )}
                                <label className="grid min-w-0 gap-1.5 font-medium">
                                    {t('content')}
                                    <MarkdownField
                                        aria-label={t('content')}
                                        maxLength={120000}
                                        value={text}
                                        disabled={save.isPending || preview.isFetching}
                                        className="max-h-64 min-h-36 resize-y font-mono text-sm font-normal"
                                        onChange={event => {
                                            edit(event.target.value);
                                            if (save.isError && !stale) {
                                                save.reset();
                                                setRequestId(newEntityId());
                                            }
                                        }}
                                    />
                                </label>
                                {data.previousText && text !== data.previousText && <SqlDiff before={data.previousText} after={text} />}
                            </>
                        )}
                        {save.isError && (
                            <div role="alert" className="text-destructive">
                                {stale ? t('changed') : t('failed')}
                                {stale && (
                                    <Button size="sm" variant="link" disabled={preview.isFetching} onClick={() => void refresh()}>
                                        {t('refresh')}
                                    </Button>
                                )}
                            </div>
                        )}
                    </div>
                )}
                <DialogFooter>
                    <Button variant="outline" disabled={save.isPending} onClick={cancel}>
                        {common('cancel')}
                    </Button>
                    <Button disabled={!data || !text.trim() || !!stale || preview.isError || preview.isFetching || save.isPending} onClick={() => save.mutate()}>
                        {t('commit')}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
