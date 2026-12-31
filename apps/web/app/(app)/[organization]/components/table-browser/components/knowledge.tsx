'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/registry/new-york-v4/ui/dialog';
import { Input } from '@/registry/new-york-v4/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/registry/new-york-v4/ui/select';
import { objectKey, type KnowledgeTarget } from '@dory/shared/types/knowledge-object';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ExternalLink, LibraryBig, Plus, Table2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { parseAsString, useQueryState } from 'nuqs';

import { executeActionClient } from '@/lib/actions/client';
import { knowledgeTarget } from '@/lib/knowledge-target';
import { DelayedLoader } from '@/components/ui/delayed-loader';
import { objectName, useObjectBindings, useObjectClient, type AvailableModel, type ObjectModel } from '@/components/knowledge/object-client';
import { confirmObjectLeave, ObjectKnowledgeView } from '@/components/knowledge/object-knowledge';
import { dictionaryUrl } from '@/app/(app)/[organization]/knowledge/dictionary-location';

type Props = { connectionId?: string; databaseName?: string; tableName?: string; driver?: string; knowledgeObject?: KnowledgeTarget };

export function TableKnowledge({ connectionId, databaseName, tableName, driver, knowledgeObject }: Props) {
    const t = useTranslations('TableBrowser');
    if (!connectionId || !tableName) return <p className="p-4 text-sm text-muted-foreground">{t('Select table to browse schema')}</p>;
    const target = knowledgeObject ?? knowledgeTarget({ connectionId, database: databaseName ?? '', table: tableName }, driver ?? '');
    const clientKey = objectKey(target);
    return <TableKnowledgePanel key={clientKey} target={target} />;
}

function ModelPicker({ models, value, choose, create = false }: { models: ObjectModel[]; value: string | null; choose: (id: string | null) => void; create?: boolean }) {
    const m = useTranslations('Memory');
    const d = useTranslations('ObjectDetail');
    return (
        <Select value={value} onValueChange={choose}>
            <SelectTrigger aria-label={m('objectChoose')} className="max-w-full" size="sm">
                <SelectValue placeholder={m('objectChoose')} />
            </SelectTrigger>
            <SelectContent>
                {models.map(entry => (
                    <SelectItem key={entry.id} value={entry.id}>
                        {entry.name}
                    </SelectItem>
                ))}
                {create && <SelectItem value="_create">{d('create')}</SelectItem>}
            </SelectContent>
        </Select>
    );
}

function AddObjectDialog({ models, target, onDone, close }: { models: AvailableModel[]; target: KnowledgeTarget; onDone: (id: string) => void; close: () => void }) {
    const d = useTranslations('ObjectDetail');
    const common = useTranslations('Common');
    const cache = useQueryClient();
    const { connectionId } = target;
    const { options, key } = useObjectClient(connectionId);
    const [selected, select] = useState<string | null>(models.length ? null : '_create');
    const [name, setName] = useState('');
    const candidate = models.find(m => m.id === selected);
    const creating = selected === '_create';
    const add = useMutation({
        networkMode: 'always',
        retry: false,
        gcTime: 0,
        mutationFn: async () => {
            if (creating) {
                const result = await executeActionClient<ObjectModel>('knowledge.create', { name: name.trim(), connectionIds: [connectionId], target }, options);
                return result.id;
            }
            if (!candidate) throw new Error('Missing model');
            const input = { knowledgeModelId: candidate.id, connectionId };
            if (candidate.connected) await executeActionClient('knowledge.addObjects', { ...input, targets: [target] }, options);
            else await executeActionClient('knowledge.addDataSource', { ...input, target }, options);
            return candidate.id;
        },
        onSettled: async id => {
            await Promise.all([
                cache.invalidateQueries({ queryKey: key }),
                cache.invalidateQueries({ queryKey: ['knowledge-models'] }),
                cache.invalidateQueries({ queryKey: ['knowledge-directory-search'] }),
                ...(id ? [cache.invalidateQueries({ queryKey: ['knowledge-model', id] })] : []),
            ]);
        },
    });
    return (
        <Dialog
            open
            onOpenChange={open => {
                if (!open && !add.isPending) close();
            }}
        >
            <DialogContent className="sm:max-w-md">
                <DialogHeader>
                    <DialogTitle>{d('addTo')}</DialogTitle>
                    <DialogDescription>{objectName(target)}</DialogDescription>
                </DialogHeader>
                <fieldset disabled={add.isPending} className="min-w-0 space-y-3">
                    <ModelPicker models={models} value={selected} choose={select} create />
                    {creating && <Input value={name} maxLength={160} onChange={e => setName(e.target.value)} aria-label={d('name')} placeholder={d('name')} />}
                    {candidate && !candidate.connected && <p className="text-sm text-muted-foreground">{d('needsSource')}</p>}
                </fieldset>
                {add.isError && (
                    <p role="alert" className="text-sm text-destructive">
                        {d('failed')}
                    </p>
                )}
                <DialogFooter>
                    <Button variant="outline" disabled={add.isPending} onClick={close}>
                        {common('cancel')}
                    </Button>
                    <Button disabled={add.isPending || (creating ? !name.trim() : !candidate)} onClick={() => add.mutate(undefined, { onSuccess: onDone })}>
                        {d('add')}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

function TableKnowledgePanel({ target }: { target: KnowledgeTarget }) {
    const { organization } = useParams<{ organization: string }>();
    const m = useTranslations('Memory');
    const d = useTranslations('ObjectDetail');
    const [chosen, choose] = useQueryState('knowledgeBase', parseAsString);
    const [adding, setAdding] = useState(false);
    const [editId, setEditId] = useState<string | null>(null);
    const client = useObjectClient(target.connectionId);
    const query = useObjectBindings(target);
    if (client.canRead && query.isPending) return <DelayedLoader />;
    if (!client.enabled || (client.canRead && query.isError))
        return (
            <p role="alert" className="p-4 text-sm text-muted-foreground">
                {m('unavailable')}
            </p>
        );
    const models = client.canRead ? (query.data ?? []) : [];
    const linked = models.filter(item => item.linked);
    const candidates = models.filter(item => !item.linked).sort((a, b) => Number(b.connected) - Number(a.connected));
    const model = linked.find(item => item.id === chosen) ?? (linked.length === 1 ? linked[0] : undefined);
    function change(id: string | null) {
        if (!id || id === model?.id || !confirmObjectLeave()) return;
        setEditId(null);
        void choose(id);
    }
    return (
        <div className="h-full overflow-y-auto p-4">
            <div className="mx-auto max-w-4xl space-y-5">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b pb-3">
                    <h2 className="flex min-w-0 items-center gap-2 break-all text-sm font-semibold">
                        <Table2 className="size-4 shrink-0 text-muted-foreground" />
                        {objectName(target)}
                    </h2>
                    <div className="flex min-w-0 flex-wrap items-center gap-3">
                        {linked.length > 1 ? (
                            <ModelPicker models={linked} value={model?.id ?? null} choose={change} />
                        ) : (
                            model && (
                                <span className="flex items-center gap-2 break-all text-sm text-muted-foreground">
                                    <LibraryBig className="size-4" />
                                    {model.name}
                                </span>
                            )
                        )}
                        {model && (
                            <Link href={dictionaryUrl(organization, model.id, target)} prefetch={false} className="inline-flex items-center gap-1 text-sm hover:underline">
                                {d('openModel')}
                                <ExternalLink className="size-3.5" />
                            </Link>
                        )}
                        {client.canWrite && (
                            <Button
                                size="sm"
                                variant="outline"
                                onClick={() => {
                                    if (confirmObjectLeave()) setAdding(true);
                                }}
                            >
                                <Plus />
                                {d('addTo')}
                            </Button>
                        )}
                    </div>
                </div>
                {!model && <p className="text-sm text-muted-foreground">{linked.length ? m('objectChoose') : d('linkHint')}</p>}
                <ObjectKnowledgeView
                    key={model?.id + '-' + String(editId === model?.id)}
                    target={target}
                    model={model ?? null}
                    context="data-source"
                    initialEdit={!!model && editId === model.id}
                />
                {adding && (
                    <AddObjectDialog
                        target={target}
                        models={candidates}
                        close={() => setAdding(false)}
                        onDone={id => {
                            setAdding(false);
                            setEditId(id);
                            void choose(id);
                        }}
                    />
                )}
            </div>
        </div>
    );
}
