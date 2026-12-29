'use client';

import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { isPluginConnection } from '@getdory/app-protocol';
import { newEntityId } from '@dory/shared/id';
import { publishMemoryText, type MemoryDocument, type MemoryVersion } from '@dory/shared/types/knowledge-memory';
import { BookOpen, History } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { executeActionClient } from '@/lib/actions/client';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/registry/new-york-v4/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/registry/new-york-v4/ui/select';
import { SqlDiff } from '@/components/work-documents/sql-diff';
import { MarkdownField, MarkdownViewer } from './markdown-field';
import { type MemoryClient, privateOptions, useMemoryClient, useMemoryDocument } from './memory-client';
import { LearnFromHistory } from './learn-from-history-dialog';

type Source = { connectionId: string; name: string };
type Props = { sources: Source[]; modelId?: string; snapshotSessionId?: string };

export function MemoryButton(props: Props) {
    const t = useTranslations('Memory');
    const [open, setOpen] = useState(false);
    if (!props.sources.length) return null;
    return (
        <>
            <Button variant="outline" size="sm" aria-haspopup="dialog" onClick={() => setOpen(true)}>
                <BookOpen />
                {t('title')}
            </Button>
            {open && <MemoryDialog {...props} close={() => setOpen(false)} />}
        </>
    );
}

export function MemoryDialog({ sources, modelId, snapshotSessionId, close }: Props & { close: () => void }) {
    const t = useTranslations('Memory');
    const [chosen, choose] = useState(sources[0]?.connectionId);
    const source = sources.find(s => s.connectionId === chosen) ?? sources[0];
    const client = useMemoryClient(source?.connectionId ?? '', snapshotSessionId);
    const [dirty, setDirty] = useState(false);
    const discard = () => !dirty || window.confirm(t('discard'));
    return (
        <Dialog
            open
            onOpenChange={open => {
                if (!open && discard()) close();
            }}
        >
            <DialogContent className="flex max-h-[90dvh] flex-col gap-4 overflow-y-auto sm:max-w-3xl" onClick={event => event.stopPropagation()}>
                <DialogHeader>
                    <DialogTitle>Memory.md</DialogTitle>
                    <DialogDescription>{t('description')}</DialogDescription>
                </DialogHeader>
                {sources.length > 1 ? (
                    <Select
                        value={source.connectionId}
                        onValueChange={id => {
                            if (id === null) return;
                            if (discard()) {
                                setDirty(false);
                                choose(id);
                            }
                        }}
                    >
                        <SelectTrigger aria-label={t('source')} className="w-full">
                            <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                            {sources.map(s => (
                                <SelectItem key={s.connectionId} value={s.connectionId}>
                                    {s.name}
                                </SelectItem>
                            ))}
                        </SelectContent>
                    </Select>
                ) : (
                    <div className="truncate text-sm font-medium">{source?.name}</div>
                )}
                {client.enabled ? (
                    <Editor key={JSON.stringify(client.key)} client={client} initialModelId={modelId} dirty={dirty} setDirty={setDirty} />
                ) : (
                    <p role="status">{t('unavailable')}</p>
                )}
            </DialogContent>
        </Dialog>
    );
}

type Draft = { value: string; revision: number | null };

function Editor({ client, initialModelId, dirty, setDirty }: { client: MemoryClient; initialModelId?: string; dirty: boolean; setDirty: (dirty: boolean) => void }) {
    const t = useTranslations('Memory');
    const { connectionId, permissions, options } = client;
    const [draft, setDraft] = useState<Draft | null>(null);
    const [picked, pick] = useState<{ text: string; target: string; personal: number | null; team: number | null }>();
    const [replacement, replace] = useState<string>();
    const [modelId, chooseModel] = useState(initialModelId);
    const [mode, change] = useState<'edit' | 'preview' | 'team' | 'learn' | 'personalHistory' | 'teamHistory'>('edit');
    const personal = useMemoryDocument(client);
    const models = useQuery({
        ...privateOptions,
        enabled: !!permissions?.knowledge.read,
        queryKey: [...client.key, 'models'],
        queryFn: ({ signal }) => executeActionClient<{ models: { id: string; name: string }[] }>('knowledge.list', { connectionId }, { ...options, signal }),
    });
    const choices = models.isSuccess ? models.data.models : [];
    const target = choices.find(m => m.id === modelId) ?? choices[0];
    const inTeam = mode === 'team' || mode === 'teamHistory';
    const team = useMemoryDocument(client, target?.id, undefined, inTeam && !!target);
    const saved = personal.data?.contentText ?? '';
    const revision = personal.data?.revision ?? null;
    const conflict = draft && draft.revision !== revision;
    const text = draft?.value ?? saved;
    const teamVersion = team.data?.revision ?? null;
    const selection = picked && picked.target === target?.id && picked.personal === revision && picked.team === teamVersion ? picked.text : '';
    const select = (value: string) => {
        pick(value && target ? { text: value, target: target.id, personal: revision, team: teamVersion } : undefined);
        replace(undefined);
    };
    const after = publishMemoryText(team.data?.contentText ?? '', selection, replacement);
    const canPublish = !!(permissions?.knowledge.write && target && revision && !dirty);
    const reset = () => {
        setDraft(null);
        setDirty(false);
        select('');
    };
    const done = async (team: boolean) => {
        reset();
        change(team ? 'team' : 'edit');
        await client.refresh();
        toast.success(t(team ? 'published' : 'saved'));
    };
    const onError = () => {
        void client.refresh();
        toast.error(t('changed'));
    };
    const save = useMutation({
        ...privateOptions,
        mutationFn: async () => {
            if (!draft || conflict) throw new Error();
            await client.save(text, draft.revision, 'manual');
        },
        onSuccess: () => done(false),
        onError,
    });
    const publish = useMutation({
        ...privateOptions,
        mutationFn: () =>
            executeActionClient<MemoryDocument>(
                'knowledge.publishMemory',
                {
                    connectionId,
                    knowledgeModelId: target?.id,
                    selection,
                    replaceText: replacement,
                    personalRevision: revision,
                    expectedRevision: team.data?.revision ?? null,
                    requestId: newEntityId(),
                },
                options,
            ),
        onSuccess: () => done(true),
        onError: () => {
            select('');
            onError();
        },
    });
    if (personal.isError) return <p role="alert">{t('unavailable')}</p>;
    if (personal.isPending) return <p role="status">{t('loading')}</p>;
    const busy = save.isPending || publish.isPending;
    if (mode === 'learn') return <LearnFromHistory client={client} back={() => change('edit')} saved={() => done(false)} />;
    if (mode === 'personalHistory' || (mode === 'teamHistory' && target && team.isSuccess)) {
        return (
            <Versions
                key={inTeam ? target?.id : 'personal'}
                client={client}
                current={inTeam ? team.data : personal.data}
                modelId={inTeam ? target?.id : undefined}
                back={() => change(inTeam ? 'team' : 'edit')}
                restored={() => done(inTeam)}
            />
        );
    }
    return (
        <>
            <div className="flex flex-wrap items-center gap-1">
                <Button size="sm" variant={!inTeam ? 'secondary' : 'ghost'} aria-pressed={!inTeam} onClick={() => change('edit')}>
                    {t('personal')}
                </Button>
                {target && (
                    <Button size="sm" disabled={busy || dirty} variant={inTeam ? 'secondary' : 'ghost'} aria-pressed={inTeam} onClick={() => change('team')}>
                        {t('team')}
                    </Button>
                )}
                <div className="grow" />
                {inTeam && team.isSuccess && team.data && (
                    <Button size="sm" variant="ghost" disabled={busy} onClick={() => change('teamHistory')}>
                        <History />
                        {t('history')} · v{team.data.revision}
                    </Button>
                )}
                {!inTeam && revision && (
                    <Button size="sm" variant="ghost" disabled={dirty || busy} onClick={() => change('personalHistory')}>
                        <History />
                        {t('history')} · v{revision}
                    </Button>
                )}
                {!inTeam && permissions?.sql.read && !isPluginConnection(connectionId) && (
                    <Button size="sm" variant="outline" disabled={dirty || busy} onClick={() => change('learn')}>
                        {t('learn')}
                    </Button>
                )}
            </div>
            {inTeam ? (
                !target ? (
                    <p role="alert">{t('unavailable')}</p>
                ) : (
                    <>
                        <Select
                            value={target.id}
                            disabled={busy}
                            onValueChange={id => {
                                if (id === null) return;
                                chooseModel(id);
                                select('');
                            }}
                        >
                            <SelectTrigger className="w-full" aria-label={t('team')}>
                                <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                                {choices.map(m => (
                                    <SelectItem key={m.id} value={m.id}>
                                        {m.name}
                                    </SelectItem>
                                ))}
                            </SelectContent>
                        </Select>
                        {team.isSuccess ? (
                            <>
                                {canPublish && (
                                    <label className="space-y-2 text-sm">
                                        {t('select')}
                                        <MarkdownField
                                            readOnly
                                            className="mt-2 h-32 resize-y font-mono text-sm"
                                            value={saved}
                                            onSelect={event => {
                                                const field = event.currentTarget;
                                                select(saved.slice(field.selectionStart, field.selectionEnd).trim());
                                            }}
                                        />
                                    </label>
                                )}
                                <p className="text-muted-foreground text-sm">{t('audience', { name: target.name })}</p>
                                {selection && canPublish ? (
                                    <>
                                        {team.data?.contentText && (
                                            <>
                                                <Button
                                                    size="sm"
                                                    variant="outline"
                                                    className="self-start"
                                                    disabled={busy}
                                                    onClick={() => replace(replacement === undefined ? '' : undefined)}
                                                >
                                                    {t(replacement === undefined ? 'replace' : 'append')}
                                                </Button>
                                                {replacement !== undefined && (
                                                    <label className="text-sm">
                                                        {t('old')}
                                                        <MarkdownField
                                                            className="mt-2 h-28 resize-y font-mono text-sm"
                                                            readOnly
                                                            value={team.data.contentText}
                                                            onSelect={event => {
                                                                const field = event.currentTarget;
                                                                replace(field.value.slice(field.selectionStart, field.selectionEnd).trim());
                                                            }}
                                                        />
                                                    </label>
                                                )}
                                            </>
                                        )}
                                        {after ? (
                                            <SqlDiff before={team.data?.contentText ?? ''} after={after} />
                                        ) : (
                                            <p role="status">{t(replacement === undefined ? 'duplicate' : 'unique')}</p>
                                        )}
                                        <Button className="self-end" disabled={!after || busy || team.isFetching} onClick={() => publish.mutate()}>
                                            {t('publish')}
                                        </Button>
                                    </>
                                ) : (
                                    <div className="min-h-24 rounded-md border p-3 text-sm">
                                        <MarkdownViewer mode="static">{team.data?.contentText || t('empty')}</MarkdownViewer>
                                    </div>
                                )}
                            </>
                        ) : (
                            <p role="status">{t(team.isError ? 'unavailable' : 'loading')}</p>
                        )}
                    </>
                )
            ) : (
                <>
                    <div className="min-h-64 overflow-auto rounded-md border">
                        {mode === 'edit' ? (
                            <MarkdownField
                                aria-label={t('personal')}
                                placeholder={t('example')}
                                maxLength={120000}
                                disabled={busy}
                                className="min-h-64 resize-y border-0 font-mono"
                                value={text}
                                onChange={event => {
                                    const value = event.target.value;
                                    setDirty(value !== saved);
                                    setDraft(value === saved ? null : { value, revision: draft ? draft.revision : revision });
                                }}
                            />
                        ) : (
                            <div className="p-4 text-sm">
                                <MarkdownViewer mode="static">{text || t('empty')}</MarkdownViewer>
                            </div>
                        )}
                    </div>
                    {conflict && (
                        <>
                            <p role="alert">{t('changed')}</p>
                            <SqlDiff before={saved} after={text} />
                            <Button variant="outline" onClick={reset}>
                                {t('reload')}
                            </Button>
                        </>
                    )}
                    <div className="flex flex-wrap items-center justify-end gap-2">
                        <span className="mr-auto text-xs text-muted-foreground">{t('private')}</span>
                        <Button variant="outline" onClick={() => change(mode === 'preview' ? 'edit' : 'preview')}>
                            {t(mode === 'preview' ? 'edit' : 'preview')}
                        </Button>
                        <Button disabled={!dirty || busy || !!conflict || (!revision && !text.trim())} onClick={() => save.mutate()}>
                            {t('save')}
                        </Button>
                    </div>
                </>
            )}
        </>
    );
}

function Versions({
    client,
    current,
    modelId,
    back,
    restored,
}: {
    client: MemoryClient;
    current?: MemoryDocument | null;
    modelId?: string;
    back: () => void;
    restored: () => Promise<void>;
}) {
    const t = useTranslations('Memory');
    const [selected, setSelected] = useState<number>();
    const scope = { connectionId: client.connectionId, knowledgeModelId: modelId };
    const versions = useQuery({
        ...privateOptions,
        queryKey: [...client.key, 'versions', modelId],
        queryFn: ({ signal }) => executeActionClient<MemoryVersion[]>('knowledge.memoryVersions', scope, { ...client.options, signal }),
    });
    const version = selected ?? current?.revision;
    const edition = useMemoryDocument(client, modelId, version, !!version);
    const restore = useMutation({
        ...privateOptions,
        mutationFn: () =>
            executeActionClient('knowledge.restoreMemory', { ...scope, restoreRevision: version, expectedRevision: current?.revision, requestId: newEntityId() }, client.options),
        onSuccess: restored,
        onError: () => {
            toast.error(t('changed'));
            void client.refresh();
            back();
        },
    });
    return (
        <>
            <div className="flex items-center gap-2">
                <Button variant="outline" size="sm" disabled={restore.isPending} onClick={back}>
                    {t('back')}
                </Button>
                <h3 className="font-medium">
                    {t(modelId ? 'team' : 'personal')} · {t('history')}
                </h3>
            </div>
            {versions.isSuccess && (
                <Select value={String(version)} disabled={restore.isPending} onValueChange={v => v !== null && setSelected(Number(v))}>
                    <SelectTrigger className="w-full" aria-label={t('history')}>
                        <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                        {versions.data.map(v => (
                            <SelectItem key={v.revision} value={String(v.revision)}>
                                v{v.revision} · {new Date(v.createdAt).toLocaleString()} · {v.createdBy}
                            </SelectItem>
                        ))}
                    </SelectContent>
                </Select>
            )}
            {versions.isError || edition.isError ? (
                <p role="alert">{t('unavailable')}</p>
            ) : (
                edition.data && (
                    <>
                        <pre className="max-h-60 overflow-auto whitespace-pre-wrap break-words text-sm">{edition.data.contentText}</pre>
                        {version !== current?.revision && (
                            <>
                                <SqlDiff before={current?.contentText ?? ''} after={edition.data.contentText} />
                                {(!modelId || client.permissions?.knowledge.write) && (
                                    <Button disabled={restore.isPending} className="self-end" onClick={() => restore.mutate()}>
                                        {t('restore')}
                                    </Button>
                                )}
                            </>
                        )}
                    </>
                )
            )}
        </>
    );
}
