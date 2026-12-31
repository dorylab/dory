'use client';

import { useState } from 'react';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/registry/new-york-v4/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/registry/new-york-v4/ui/select';
import { Textarea } from '@/registry/new-york-v4/ui/textarea';
import { newEntityId } from '@dory/shared/id';
import { objectKind, type KnowledgeTarget, type ObjectMemory } from '@dory/shared/types/knowledge-object';
import { LockKeyhole, Pencil, MoreHorizontal, History, Trash2, Users } from 'lucide-react';
import { useFormatter, useTranslations } from 'next-intl';
import { toast } from 'sonner';

import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/registry/new-york-v4/ui/dropdown-menu';
import { useMemoryClient, useMemoryDocument } from './memory-client';
import { MemoryDialog } from './memory-dialog';
import { objectName, useChangeObject, type ObjectModel } from './object-client';

type Visibility = 'personal' | 'team';
type Props = { target: KnowledgeTarget; model: ObjectModel | null; canWrite: boolean; connectionName?: string };
type Draft = { kind: 'memory' | 'delete'; memory: ObjectMemory };

function MemoryEditor({ target, model, draft, close, connectionName }: Props & { draft: Draft; close: () => void }) {
    const t = useTranslations('KnowledgeObjects');
    const d = useTranslations('ObjectDetail');
    const m = useTranslations('Memory');
    const common = useTranslations('Common');
    const memory = draft.memory;
    const removing = draft.kind === 'delete';
    const [text, setText] = useState(memory?.text ?? '');
    const initialScope = memory.knowledgeModelId;
    const [modelId, setModelId] = useState(initialScope);
    const visibility: Visibility = memory.visibility ?? 'personal';
    const experience = useTranslations('Experience');
    const [requestId] = useState(newEntityId);
    const change = useChangeObject({ target, knowledgeModelId: model?.id ?? null });
    const dirty = text !== (memory?.text ?? '') || modelId !== initialScope;
    function cancel() {
        if (!change.isPending && (!dirty || window.confirm(m('discard')))) close();
    }
    function save() {
        const done = () => {
            close();
            toast.success(removing ? t('removed') : experience('updated'));
        };
        if (draft.kind === 'delete') change.mutate({ type: 'delete', memory: draft.memory }, { onSuccess: done });
        else change.mutate({ type: 'memory', text, modelId, requestId, memory, visibility }, { onSuccess: done });
    }
    return (
        <Dialog open onOpenChange={open => !open && cancel()}>
            <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
                <DialogHeader>
                    <DialogTitle>{removing ? t('removeMemory') : t('editMemory')}</DialogTitle>
                    <DialogDescription className="break-all">
                        {[connectionName, target.database ? objectName(target) : target.table].filter(Boolean).join(' / ') || target.connectionId}
                    </DialogDescription>
                </DialogHeader>
                {removing ? (
                    <p className="whitespace-pre-wrap break-words">{text}</p>
                ) : (
                    <>
                        <Textarea
                            value={text}
                            maxLength={2000}
                            disabled={change.isPending}
                            aria-label={t('memory')}
                            onChange={e => setText(e.target.value)}
                            placeholder={m('example')}
                            className="min-h-28"
                        />
                        <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                            {d('visibility')}
                            <span>{d(visibility)}</span>
                        </div>
                        <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                            {m('objectScope')}
                            {model ? (
                                <Select
                                    value={modelId ?? 'all'}
                                    disabled={change.isPending}
                                    onValueChange={value => {
                                        if (value) setModelId(value === 'all' ? null : value);
                                    }}
                                >
                                    <SelectTrigger aria-label={m('objectScope')} className="max-w-full">
                                        <SelectValue />
                                    </SelectTrigger>
                                    <SelectContent>
                                        <SelectItem value={model.id}>{model.name}</SelectItem>
                                        <SelectItem value="all">{m('objectUniversal')}</SelectItem>
                                    </SelectContent>
                                </Select>
                            ) : (
                                <span>{m('objectUniversal')}</span>
                            )}
                        </div>
                        {visibility === 'team' && <p className="text-xs text-muted-foreground">{d('teamHint')}</p>}
                    </>
                )}
                {change.isError && (
                    <p role="alert" className="text-sm text-destructive">
                        {m('changed')}
                    </p>
                )}
                <DialogFooter>
                    <Button variant="outline" disabled={change.isPending} onClick={cancel}>
                        {common('cancel')}
                    </Button>
                    <Button disabled={change.isPending || (!removing && (!dirty || !text.trim()))} variant={removing ? 'destructive' : 'default'} onClick={save}>
                        {common(removing ? 'delete' : 'save')}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

export function ObjectMemories(props: Props & { memories: ObjectMemory[] }) {
    const { model, target, memories, canWrite, connectionName } = props;
    const t = useTranslations('KnowledgeObjects');
    const d = useTranslations('ObjectDetail');
    const m = useTranslations('Memory');
    const common = useTranslations('Common');
    const format = useFormatter();
    const [draft, setDraft] = useState<Draft | null>(null);
    const [open, setOpen] = useState(false);
    const [notes, setNotes] = useState(false);
    const exp = useTranslations('Experience');
    const connection = objectKind(target) === 'connection';
    const client = useMemoryClient(target.connectionId);
    const personal = useMemoryDocument(client, null, undefined, connection);
    const team = useMemoryDocument(client, model?.id, undefined, connection && !!model && !!client.permissions?.knowledge.read);
    const hasNotes = connection && !!(personal.data || team.data);
    if (!memories.length && !hasNotes) return null;
    return (
        <>
            <DropdownMenu modal={false}>
                <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" aria-label={exp('more')} />}>
                    <MoreHorizontal />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                    <DropdownMenuItem onClick={() => setOpen(true)}>
                        <History />
                        {exp('history')}
                    </DropdownMenuItem>
                </DropdownMenuContent>
            </DropdownMenu>
            <Dialog open={open} onOpenChange={setOpen}>
                <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
                    <DialogHeader>
                        <DialogTitle>{exp('history')}</DialogTitle>
                        <DialogDescription>{exp('historyHint')}</DialogDescription>
                    </DialogHeader>
                    {hasNotes && (
                        <Button variant="outline" size="sm" onClick={() => setNotes(true)}>
                            {exp('legacyDoc')}
                        </Button>
                    )}
                    <ul className="divide-y">
                        {memories.map(item => {
                            const visibility = item.visibility ?? 'personal';
                            const Icon = visibility === 'team' ? Users : LockKeyhole;
                            return (
                                <li key={item.id} className="flex items-start gap-2 py-3">
                                    <div className="min-w-0 flex-1">
                                        <p className="whitespace-pre-wrap break-words">{item.text}</p>
                                        <p className="mt-1 break-words text-xs text-muted-foreground">
                                            <Icon className="mr-1 inline size-3" />
                                            {d(visibility)} · {item.knowledgeModelId ? model?.name : m('objectUniversal')} · {t(item.origin)}
                                            {item.updatedAt && (
                                                <>
                                                    {' '}
                                                    ·{' '}
                                                    <time dateTime={item.updatedAt}>{format.dateTime(new Date(item.updatedAt), { dateStyle: 'medium', timeStyle: 'short' })}</time>
                                                </>
                                            )}
                                        </p>
                                    </div>
                                    {(item.canEdit ?? (visibility === 'personal' || canWrite)) && (
                                        <>
                                            <Button variant="ghost" size="icon-sm" aria-label={common('edit')} onClick={() => setDraft({ kind: 'memory', memory: item })}>
                                                <Pencil />
                                            </Button>
                                            <Button variant="ghost" size="icon-sm" aria-label={common('delete')} onClick={() => setDraft({ kind: 'delete', memory: item })}>
                                                <Trash2 />
                                            </Button>
                                        </>
                                    )}
                                </li>
                            );
                        })}
                    </ul>
                    {draft && <MemoryEditor {...props} draft={draft} close={() => setDraft(null)} />}
                    {notes && (
                        <MemoryDialog
                            sources={[{ connectionId: target.connectionId, name: connectionName || target.connectionId }]}
                            modelId={model?.id}
                            close={() => setNotes(false)}
                        />
                    )}
                </DialogContent>
            </Dialog>
        </>
    );
}
