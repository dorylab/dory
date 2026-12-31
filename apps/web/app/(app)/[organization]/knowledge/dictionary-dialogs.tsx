'use client';

import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { objectKey, objectKind, type KnowledgeTarget } from '@dory/shared/types/knowledge-object';
import { useTranslations } from 'next-intl';
import { ChevronRight } from 'lucide-react';

import { privateOptions } from '@/components/knowledge/memory-client';
import { useObjectClient, useObjectMembership } from '@/components/knowledge/object-client';
import { DelayedLoader } from '@/components/ui/delayed-loader';
import { executeActionClient } from '@/lib/actions/client';
import { knowledgeTarget } from '@/lib/knowledge-target';
import { AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/registry/new-york-v4/ui/alert-dialog';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Checkbox } from '@/registry/new-york-v4/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/registry/new-york-v4/ui/dialog';
import { Input } from '@/registry/new-york-v4/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/registry/new-york-v4/ui/select';

import { objectLabel, type Dictionary, type DictionaryNode } from './dictionary-data';

type PickerProps = {
    modelId: string;
    dictionary: Dictionary;
    parent?: KnowledgeTarget;
    preselect?: boolean;
    close: () => void;
    added: (targets: KnowledgeTarget[]) => void;
};
type TableList = { tables: { name: string; target?: KnowledgeTarget }[]; schemas?: string[] };
const pageSize = 100;

export function AddObjectsDialog({ modelId, dictionary, parent, preselect, close, added }: PickerProps) {
    const t = useTranslations('Dictionary');
    const common = useTranslations('Common');
    const structure = useTranslations('Knowledge.Structure');
    const [sourceId, setSourceId] = useState(parent?.connectionId);
    const [chosen, setChosen] = useState(parent?.database);
    const [selected, setSelected] = useState<KnowledgeTarget[]>(() => (preselect && parent ? [parent] : []));
    const [search, setSearch] = useState((preselect ? parent?.table : null) ?? parent?.schema ?? '');
    const [limit, setLimit] = useState(pageSize);
    const source = dictionary.sources.find(item => item.connectionId === sourceId) ?? dictionary.sources[0];
    const connectionId = source?.connectionId ?? '';
    const client = useObjectClient(connectionId);
    const change = useObjectMembership(connectionId, modelId);
    const scope = { connectionId, knowledgeModelId: modelId };
    const databases = useQuery({
        ...privateOptions,
        networkMode: 'always' as const,
        queryKey: [...client.key, modelId, 'databases'],
        enabled: client.canWrite,
        queryFn: ({ signal }) => executeActionClient<{ databases: { value: string; label: string }[] }>('knowledge.metadata', scope, { ...client.options, signal }),
    });
    const choices = databases.data?.databases ?? [];
    const database = choices.find(option => option.value === chosen)?.value ?? choices[0]?.value ?? '';
    const tables = useQuery({
        ...privateOptions,
        networkMode: 'always' as const,
        queryKey: [...client.key, modelId, 'catalog', database],
        enabled: client.canWrite && databases.isSuccess,
        queryFn: ({ signal }) => executeActionClient<TableList>('knowledge.metadata', { ...scope, database, includeObjects: true }, { ...client.options, signal }),
    });
    const term = search.trim().toLocaleLowerCase();
    const objects = useMemo(() => {
        const items: KnowledgeTarget[] = [];
        const schemas = new Set(tables.data?.schemas);
        for (const row of tables.data?.tables ?? []) {
            const target = row.target ?? knowledgeTarget({ connectionId, database, table: row.name }, source?.engine ?? '');
            if (target.schema) schemas.add(target.schema);
            items.push(target);
        }
        const parents = Array.from(schemas, schema => ({ connectionId, database, schema, table: null, objectType: 'schema' as const }));
        return [...parents, ...items].filter(target => [target.database, target.schema, target.table].filter(Boolean).join('.').toLocaleLowerCase().includes(term));
    }, [connectionId, database, source?.engine, tables.data, term]);
    const selectedKeys = new Set(selected.map(objectKey));
    const locked = change.isPending;
    const usable = selected.filter(item => item.connectionId === connectionId && !dictionary.nodes.get(objectKey(item))?.shared);
    function row(target: KnowledgeTarget, label?: string) {
        const key = objectKey(target);
        const linked = !!dictionary.nodes.get(key)?.shared;
        const name = label ?? [target.schema, target.table].filter(Boolean).join('.');
        return (
            <label key={key} className="flex min-w-0 cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-muted">
                <Checkbox
                    aria-label={name}
                    disabled={locked || linked || (!selectedKeys.has(key) && usable.length >= pageSize)}
                    checked={linked || selectedKeys.has(key)}
                    onCheckedChange={value => setSelected(prev => (value ? [...prev, target] : prev.filter(item => objectKey(item) !== key)))}
                />
                <span className="min-w-0 flex-1 truncate" title={name}>
                    {name}
                </span>
                <span className="text-xs text-muted-foreground">{linked ? t('added') : t(objectKind(target))}</span>
            </label>
        );
    }
    function resetResults() {
        setSearch('');
        setLimit(pageSize);
        change.reset();
    }
    async function submit() {
        if (!usable.length || locked) return;
        try {
            await change.mutateAsync({ type: 'add', targets: usable });
            added(usable);
        } catch {
            // The inline error leaves the selection intact for a retry.
        }
    }
    return (
        <Dialog open onOpenChange={open => !open && !locked && close()}>
            <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
                <DialogHeader>
                    <DialogTitle>{t('addObjects')}</DialogTitle>
                    <DialogDescription>
                        {preselect && parent
                            ? t('shareHint', { name: [parent.database, parent.schema, parent.table].filter(Boolean).join('.') || source?.name || parent.connectionId })
                            : t('pickerHint')}
                    </DialogDescription>
                </DialogHeader>
                <div className="flex flex-wrap gap-2">
                    <Select
                        value={connectionId}
                        disabled={locked || selected.length > 0}
                        onValueChange={value => {
                            if (value) {
                                setSourceId(value);
                                setChosen(undefined);
                                resetResults();
                            }
                        }}
                    >
                        <SelectTrigger aria-label={t('connection')} className="min-w-0 flex-1">
                            <SelectValue>{source?.name}</SelectValue>
                        </SelectTrigger>
                        <SelectContent>
                            {dictionary.sources.map(item => (
                                <SelectItem key={item.connectionId} value={item.connectionId}>
                                    {item.name}
                                </SelectItem>
                            ))}
                        </SelectContent>
                    </Select>
                    {choices.length > 1 && (
                        <Select
                            value={database}
                            disabled={locked}
                            onValueChange={value => {
                                if (value) {
                                    setChosen(value);
                                    resetResults();
                                }
                            }}
                        >
                            <SelectTrigger aria-label={t('database')} className="min-w-0 flex-1">
                                <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                                {choices.map(item => (
                                    <SelectItem key={item.value} value={item.value}>
                                        {item.label}
                                    </SelectItem>
                                ))}
                            </SelectContent>
                        </Select>
                    )}
                </div>
                <Input
                    type="search"
                    aria-label={t('search')}
                    placeholder={t('search')}
                    value={search}
                    onChange={e => {
                        setSearch(e.currentTarget.value);
                        setLimit(pageSize);
                    }}
                />
                <div className="max-h-[42dvh] min-h-32 overflow-y-auto rounded-md border p-1.5">
                    {source && row({ connectionId, database: '', schema: null, table: null, objectType: 'connection' }, source.name)}
                    {choices
                        .filter(item => item.value === database || (term && item.label.toLocaleLowerCase().includes(term)))
                        .map(item => (
                            <div key={item.value} className="flex items-center [&>label]:flex-1">
                                {row({ connectionId, database: item.value, schema: null, table: null }, item.label)}
                                {item.value !== database && (
                                    <Button
                                        variant="ghost"
                                        size="icon-sm"
                                        aria-label={t('browse', { name: item.label })}
                                        onClick={() => {
                                            setChosen(item.value);
                                            resetResults();
                                        }}
                                    >
                                        <ChevronRight />
                                    </Button>
                                )}
                            </div>
                        ))}
                    {databases.isError || tables.isError ? (
                        <div role="alert" className="flex items-center justify-between gap-2 p-2 text-sm text-muted-foreground">
                            {structure('unavailable')}
                            <Button variant="outline" size="sm" onClick={() => void (databases.isError ? databases : tables).refetch()}>
                                {t('retry')}
                            </Button>
                        </div>
                    ) : databases.isPending || tables.isPending ? (
                        <DelayedLoader />
                    ) : (
                        <div className={database ? 'ms-3 border-s ps-1' : undefined}>
                            {objects.slice(0, limit).map(target => row(target))}
                            {!objects.length && <p className="p-2 text-sm text-muted-foreground">{common('noData')}</p>}
                            {objects.length > limit && (
                                <Button variant="ghost" size="sm" onClick={() => setLimit(limit + pageSize)}>
                                    {t('more')}
                                </Button>
                            )}
                        </div>
                    )}
                </div>
                {change.isError && (
                    <p role="alert" className="text-sm text-destructive">
                        {change.error.message}
                    </p>
                )}
                <DialogFooter>
                    <div className="me-auto flex items-center gap-2 text-sm text-muted-foreground" role="status">
                        {t('selected', { count: usable.length })}
                        {usable.length >= pageSize && t('batchLimit', { count: pageSize })}
                        {!!selected.length && (
                            <Button variant="ghost" size="sm" disabled={locked} onClick={() => setSelected([])}>
                                {t('clear')}
                            </Button>
                        )}
                    </div>
                    <Button variant="outline" disabled={locked} onClick={close}>
                        {common('cancel')}
                    </Button>
                    <Button disabled={!client.canWrite || locked || !usable.length || dictionary.pending} onClick={() => void submit()}>
                        {t('add')}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

export type Removal = { node: DictionaryNode; personal: boolean };

function descendants(node: DictionaryNode, personal: boolean): number {
    return node.children.reduce((sum, child) => sum + Number(!!(personal ? child.personal : child.shared)) + descendants(child, personal), 0);
}

type RemoveProps = { modelId: string; removal: Removal; beforeRemove?: () => boolean; close: () => void; removed: () => void };

export function RemoveObjectDialog({ modelId, removal, beforeRemove, close, removed }: RemoveProps) {
    const { node, personal } = removal;
    const { target } = node;
    const t = useTranslations('Dictionary');
    const common = useTranslations('Common');
    const count = descendants(node, personal);
    const change = useObjectMembership(target.connectionId, modelId);
    const label = t(personal ? 'removePersonal' : 'removeShared');
    function remove() {
        if (beforeRemove && !beforeRemove()) return;
        change.mutate({ type: 'remove', target, personal }, { onSuccess: removed });
    }
    return (
        <AlertDialog open onOpenChange={open => !open && !change.isPending && close()}>
            <AlertDialogContent>
                <AlertDialogHeader>
                    <AlertDialogTitle>{t('removeTitle', { name: objectLabel(target, node.name) })}</AlertDialogTitle>
                    <AlertDialogDescription>
                        {t(personal ? 'personalImpact' : 'sharedImpact')} {count > 0 && t('childCount', { count })}
                    </AlertDialogDescription>
                </AlertDialogHeader>
                {change.isError && (
                    <p role="alert" className="text-sm text-destructive">
                        {change.error.message}
                    </p>
                )}
                <AlertDialogFooter>
                    <Button variant="outline" disabled={change.isPending} onClick={close}>
                        {common('cancel')}
                    </Button>
                    <Button variant="destructive" disabled={change.isPending} onClick={remove}>
                        {label}
                    </Button>
                </AlertDialogFooter>
            </AlertDialogContent>
        </AlertDialog>
    );
}
