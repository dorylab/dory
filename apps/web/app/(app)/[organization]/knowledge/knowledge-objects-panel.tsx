'use client';

import { useState, type ReactNode } from 'react';
import { Button } from '@/registry/new-york-v4/ui/button';
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from '@/registry/new-york-v4/ui/context-menu';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/registry/new-york-v4/ui/dropdown-menu';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/registry/new-york-v4/ui/table';
import { objectKey, objectKind, objectParents, type KnowledgeTarget } from '@dory/shared/types/knowledge-object';
import { useQuery } from '@tanstack/react-query';
import { Cable, Database, Eye, FilePen, Folder, Link2, MoreHorizontal, Plus, Table2, TriangleAlert, Unlink } from 'lucide-react';
import { useTranslations } from 'next-intl';

import { executeActionClient } from '@/lib/actions/client';
import { DelayedLoader } from '@/components/ui/delayed-loader';
import { FileTreeName } from '@/components/ai-elements/file-tree';
import { ObjectKnowledgeView } from '@/components/knowledge/object-knowledge';

import { useBranches, useDictionary, type Branches, type Dictionary, type DictionaryNode } from './dictionary-data';
import type { Removal } from './dictionary-dialogs';
import { TreeDisclosure, treeRowClassName } from './knowledge-navigation';
import type { KnowledgeModelView } from './knowledge-page.client';
import { StructureChecks } from './structure-checks';

const icons = { connection: Cable, database: Database, schema: Folder, table: Table2, view: Eye };
const pageSize = 100;
type MenuActions = {
    write: boolean;
    add: (parent?: KnowledgeTarget, preselect?: boolean) => void;
    remove: (removal: Removal) => void;
    edit: (target: KnowledgeTarget) => void;
    source: (target: KnowledgeTarget) => void;
};
export type DictionaryView = {
    dictionary: Dictionary;
    branches: Branches;
    active: boolean;
    selected: KnowledgeTarget | null;
    select: (target: KnowledgeTarget | null) => void;
    actions?: MenuActions;
};
function MissingObject() {
    const t = useTranslations('ObjectDetail');
    return <TriangleAlert className="size-4 shrink-0 text-destructive" role="img" aria-label={t('missing')} />;
}
function MenuItems({ node, actions, context = false }: { node: DictionaryNode; actions: MenuActions; context?: boolean }) {
    const t = useTranslations('Dictionary');
    const Item = context ? ContextMenuItem : DropdownMenuItem;
    return (
        <>
            <Item onClick={() => actions.source(node.target)}>
                <Link2 />
                {t('openSource')}
            </Item>
            {actions.write && !node.shared && (
                <Item onClick={() => actions.add(node.target, true)}>
                    <Plus />
                    {t('addShared')}
                </Item>
            )}
            {actions.write && !node.target.table && (
                <Item onClick={() => actions.add(node.target)}>
                    <Plus />
                    {t('addChildren')}
                </Item>
            )}
            {actions.write && node.shared && (
                <Item onClick={() => actions.edit(node.target)}>
                    <FilePen />
                    {t(node.hasDocument ? 'editDoc' : 'writeDoc')}
                </Item>
            )}
            {node.personal && (
                <Item variant="destructive" onClick={() => actions.remove({ node, personal: true })}>
                    <Unlink />
                    {t('removePersonal')}
                </Item>
            )}
            {actions.write && node.shared && (
                <Item variant="destructive" onClick={() => actions.remove({ node, personal: false })}>
                    <Unlink />
                    {t('removeShared')}
                </Item>
            )}
        </>
    );
}
function NodeMenu({ node, actions }: { node: DictionaryNode; actions: MenuActions }) {
    const t = useTranslations('Knowledge.Documents');
    return (
        <DropdownMenu modal={false}>
            <DropdownMenuTrigger render={<Button size="icon-sm" variant="ghost" aria-label={t('Actions', { name: node.name })} />}>
                <MoreHorizontal />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
                <MenuItems node={node} actions={actions} />
            </DropdownMenuContent>
        </DropdownMenu>
    );
}
function Toggle({ node, branches }: { node: DictionaryNode; branches: Branches }) {
    const t = useTranslations('Knowledge.Documents');
    const open = branches.expanded.has(node.key);
    return (
        <TreeDisclosure label={t(open ? 'Collapse' : 'Expand', { name: node.name })} open={open} onToggle={node.children.length ? () => branches.toggle(node.key) : undefined} />
    );
}

function TreeRows({ nodes, view }: { nodes: DictionaryNode[]; view: DictionaryView }) {
    const t = useTranslations('Dictionary');
    const { selected, branches, select, actions } = view;
    const [limit, setLimit] = useState(pageSize);
    const selectedKey = selected && objectKey(selected);
    const path = new Set(selected ? [...objectParents(selected), selected].map(objectKey) : []);
    const visible = nodes.slice(0, limit);
    // A search result can select a leaf on a later page of a large tree.
    if (nodes.length > limit) {
        const current = nodes.find((node, i) => i >= limit && path.has(node.key));
        if (current) visible.push(current);
    }
    return (
        <>
            {visible.map(node => {
                const Icon = icons[objectKind(node.target)];
                const row = (
                    <div className={treeRowClassName + ' group'}>
                        <Toggle node={node} branches={branches} />
                        <button
                            className="flex min-w-0 flex-1 items-center gap-1.5 py-1.5 text-start text-sm"
                            title={node.name}
                            aria-current={selectedKey === node.key ? 'page' : undefined}
                            onClick={() => select(node.target)}
                        >
                            <Icon size={15} className="shrink-0 text-muted-foreground" />
                            <FileTreeName>{node.name}</FileTreeName>
                            {node.missing && <MissingObject />}
                        </button>
                        {actions && (
                            <div className="hidden group-focus-within:block group-hover:block [@media(pointer:coarse)]:block">
                                <NodeMenu node={node} actions={actions} />
                            </div>
                        )}
                    </div>
                );
                return (
                    <li key={node.key}>
                        {actions ? (
                            <ContextMenu>
                                <ContextMenuTrigger render={row} />
                                <ContextMenuContent>
                                    <MenuItems node={node} context actions={actions} />
                                </ContextMenuContent>
                            </ContextMenu>
                        ) : (
                            row
                        )}
                        {!!node.children.length && branches.expanded.has(node.key) && (
                            <ul className="ms-2 border-s ps-1">
                                <TreeRows nodes={node.children} view={view} />
                            </ul>
                        )}
                    </li>
                );
            })}
            {nodes.length > visible.length && (
                <li>
                    <Button variant="ghost" size="sm" onClick={() => setLimit(limit + pageSize)}>
                        {t('more')}
                    </Button>
                </li>
            )}
        </>
    );
}

export function DictionaryTree({ view, open, toggle, add }: { view: DictionaryView; open: boolean; toggle: () => void; add?: () => void }) {
    const docs = useTranslations('Knowledge.Documents');
    const objects = useTranslations('KnowledgeObjects');
    const t = useTranslations('Dictionary');
    const { dictionary, select, active, selected } = view;
    const name = objects('dictionary');
    return (
        <li>
            <div className={treeRowClassName + ' px-1'}>
                <TreeDisclosure open={open} label={docs(open ? 'Collapse' : 'Expand', { name })} onToggle={dictionary.roots.length ? toggle : undefined} />
                <button
                    aria-current={active && !selected ? 'page' : undefined}
                    className="flex min-w-0 flex-1 items-center gap-2 py-1.5 text-start text-sm"
                    onClick={() => select(null)}
                >
                    <Database size={16} className="shrink-0" />
                    <FileTreeName>{name}</FileTreeName>
                </button>
                {add && (
                    <Button variant="ghost" size="icon-sm" aria-label={t('addObjects')} onClick={add}>
                        <Plus />
                    </Button>
                )}
            </div>
            {open && !!dictionary.roots.length && (
                <ul className="ms-2 border-s ps-1">
                    <TreeRows nodes={dictionary.roots} view={view} />
                </ul>
            )}
        </li>
    );
}

// Non-current knowledge bases only fetch their saved object index once the user expands them.
export function OtherDictionary({ organization, modelId, select, add }: { organization: string; modelId: string; select: DictionaryView['select']; add?: () => void }) {
    const [open, setOpen] = useState(false);
    const model = useQuery({
        queryKey: ['knowledge-model', modelId],
        queryFn: ({ signal }) => executeActionClient<KnowledgeModelView>('knowledge.get', { knowledgeModelId: modelId }, { organizationId: organization, signal }),
    });
    const dictionary = useDictionary(modelId, model.data?.dataSources ?? []);
    const branches = useBranches();
    return <DictionaryTree view={{ dictionary, branches, active: false, selected: null, select }} open={open} toggle={() => setOpen(prev => !prev)} add={add} />;
}

function DictionaryTable({ view }: { view: DictionaryView }) {
    const t = useTranslations('Dictionary');
    const [limit, setLimit] = useState(pageSize);
    const { branches, select, dictionary, actions } = view;
    const rows: ReactNode[] = [];
    function visit(nodes: DictionaryNode[], depth: number) {
        for (const node of nodes) {
            if (rows.length > limit) break;
            const Icon = icons[objectKind(node.target)];
            rows.push(
                <TableRow key={node.key}>
                    <TableCell>
                        <div className="flex items-center" style={{ paddingInlineStart: depth * 16 }}>
                            <Toggle node={node} branches={branches} />
                            <button className="flex min-w-0 items-center gap-2 py-1 font-medium hover:underline" onClick={() => select(node.target)}>
                                <Icon className="size-4 shrink-0 text-muted-foreground" />
                                {node.missing && <MissingObject />}
                                <span className="max-w-80 truncate" title={node.name}>
                                    {node.name}
                                </span>
                            </button>
                        </div>
                    </TableCell>
                    <TableCell>{t(objectKind(node.target))}</TableCell>
                    <TableCell className={node.hasDocument ? '' : 'text-muted-foreground'}>{t(node.hasDocument ? 'documented' : 'unwritten')}</TableCell>
                    <TableCell className="text-muted-foreground">
                        {node.updatedAt ? <time dateTime={node.updatedAt}>{new Date(node.updatedAt).toLocaleString()}</time> : '—'}
                    </TableCell>
                    <TableCell>{actions && <NodeMenu node={node} actions={actions} />}</TableCell>
                </TableRow>,
            );
            if (branches.expanded.has(node.key)) visit(node.children, depth + 1);
        }
    }
    visit(dictionary.roots, 0);
    return (
        <div className="rounded-md border">
            <Table>
                <TableHeader>
                    <TableRow>
                        <TableHead>{t('name')}</TableHead>
                        <TableHead>{t('type')}</TableHead>
                        <TableHead>{t('documentation')}</TableHead>
                        <TableHead>{t('updated')}</TableHead>
                        <TableHead className="w-10" />
                    </TableRow>
                </TableHeader>
                <TableBody>{rows.slice(0, limit)}</TableBody>
            </Table>
            {rows.length > limit && (
                <Button variant="ghost" className="w-full" onClick={() => setLimit(limit + pageSize)}>
                    {t('more')}
                </Button>
            )}
        </div>
    );
}

export function KnowledgeObjectsPanel({ model, view, initialEdit }: { model: KnowledgeModelView; view: DictionaryView; initialEdit: boolean }) {
    const objects = useTranslations('KnowledgeObjects');
    const t = useTranslations('Dictionary');
    const { dictionary, selected, select, actions } = view;
    const source = dictionary.sources.find(item => item.connectionId === selected?.connectionId);
    const entry = selected && dictionary.nodes.get(objectKey(selected));
    const hasSource = dictionary.sources.length > 0;
    const canAdd = actions?.write && (hasSource || !model.dataSources.length);
    return (
        <div data-testid="knowledge-objects-panel" className="min-w-0 space-y-4">
            {dictionary.error && (
                <p role="alert" className="text-sm text-destructive">
                    {dictionary.error.message}
                </p>
            )}
            {selected && entry && source ? (
                <ObjectKnowledgeView
                    key={entry.key + String(initialEdit)}
                    target={entry.target}
                    missing={entry.missing}
                    model={model}
                    onSelect={select}
                    connectionName={source.name}
                    initialEdit={initialEdit}
                />
            ) : dictionary.pending ? (
                <DelayedLoader />
            ) : (
                <>
                    <div className="flex flex-wrap items-center justify-between gap-3">
                        <h2 className="font-semibold">{objects('dictionary')}</h2>
                        <div className="flex flex-wrap gap-2">
                            {actions?.write && hasSource && <StructureChecks organizationId={model.organizationId} knowledgeModelId={model.id} sources={dictionary.sources} />}
                            {canAdd && (
                                <Button size="sm" onClick={() => actions.add()}>
                                    <Plus />
                                    {t(hasSource ? 'addObjects' : 'linkSource')}
                                </Button>
                            )}
                        </div>
                    </div>
                    {selected && (
                        <p role="status" className="text-sm text-muted-foreground">
                            {t('notLinked')}
                        </p>
                    )}
                    {!dictionary.roots.length ? (
                        <div className="space-y-1 rounded-md border border-dashed p-5">
                            <h3 className="text-sm font-medium">{t(hasSource ? 'emptyTitle' : 'linkSource')}</h3>
                            <p className="text-sm text-muted-foreground">{hasSource ? t('emptyHint') : objects('noSource')}</p>
                        </div>
                    ) : (
                        <>
                            <p className="text-sm text-muted-foreground">{t('hint')}</p>
                            <DictionaryTable view={view} />
                        </>
                    )}
                </>
            )}
        </div>
    );
}
