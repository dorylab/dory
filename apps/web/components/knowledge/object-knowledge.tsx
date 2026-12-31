'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/registry/new-york-v4/ui/table';
import { objectKey, objectKind, objectParents, type KnowledgeTarget } from '@dory/shared/types/knowledge-object';
import { useQuery } from '@tanstack/react-query';
import { ChevronRight, ExternalLink, RefreshCw, Sparkles, TriangleAlert } from 'lucide-react';
import { useTranslations } from 'next-intl';

import { executeActionClient } from '@/lib/actions/client';
import { DelayedLoader } from '@/components/ui/delayed-loader';

import { privateOptions } from './memory-client';
import { objectSourceUrl, useObjectClient, useObjectIndex, useObjectKnowledge, type ObjectModel, type ObjectScope } from './object-client';
import { confirmObjectLeave, ObjectDocumentation } from './object-documentation';
import { ObjectMemories } from './object-memories';
import { CandidateCard } from './candidate-card';
import { useCandidates } from './candidate-client';

export { confirmObjectLeave };

type ObjectProps = {
    target: KnowledgeTarget;
    model: ObjectModel | null;
    connectionName?: string;
    onSelect?: (target: KnowledgeTarget | null) => void;
    initialEdit?: boolean;
    missing?: boolean;
    context?: 'knowledge' | 'data-source';
};
type TableFacts = { comment: string | null; columns: { columnName: string; columnType: string; nullable: boolean | null; comment: string | null }[] };

function SourceColumns({ target, knowledgeModelId }: ObjectScope) {
    const t = useTranslations('TableBrowser');
    const d = useTranslations('ObjectDetail');
    const c = useTranslations('Common');
    const [expanded, setExpanded] = useState(false);
    const client = useObjectClient(target.connectionId);
    const facts = useQuery({
        ...privateOptions,
        networkMode: 'always',
        staleTime: 60000,
        enabled: expanded && client.canRead && !!knowledgeModelId,
        queryKey: [...client.key, knowledgeModelId, 'schema', target],
        queryFn: ({ signal }) => executeActionClient<TableFacts>('knowledge.describeObject', { target, knowledgeModelId }, { ...client.options, signal }),
    });
    return (
        <details className="group border-t pt-4" onToggle={e => setExpanded(e.currentTarget.open)}>
            <summary className="flex cursor-pointer items-center gap-2 font-medium">
                <ChevronRight className="size-4 text-muted-foreground group-open:rotate-90" />
                {t('Columns')}
                {facts.data && <span className="font-normal text-muted-foreground">{facts.data.columns.length}</span>}
            </summary>
            {expanded && (
                <>
                    <div className="mt-2 flex items-center justify-between gap-2">
                        <p className="min-w-0 break-words text-muted-foreground">{facts.data?.comment}</p>
                        <Button variant="ghost" size="sm" disabled={facts.isFetching} onClick={() => void facts.refetch()}>
                            <RefreshCw />
                            {c('refresh')}
                        </Button>
                    </div>
                    {facts.isFetching && !facts.data && <DelayedLoader />}
                    {(facts.isError || facts.isPaused) && (
                        <p role="status" className="flex items-center gap-2 py-2 text-muted-foreground">
                            <TriangleAlert className="size-4" />
                            {d('unavailable')}
                        </p>
                    )}
                    {facts.data && (
                        <div className="max-h-80 overflow-auto">
                            <Table>
                                <TableHeader>
                                    <TableRow>
                                        <TableHead>{t('Column name')}</TableHead>
                                        <TableHead>{t('Column type')}</TableHead>
                                        <TableHead>{t('Nullable')}</TableHead>
                                        <TableHead>{t('Comment')}</TableHead>
                                    </TableRow>
                                </TableHeader>
                                <TableBody>
                                    {facts.data.columns.map(column => (
                                        <TableRow key={column.columnName}>
                                            <TableCell className="font-mono text-xs">{column.columnName}</TableCell>
                                            <TableCell>{column.columnType}</TableCell>
                                            <TableCell>{column.nullable === null ? '—' : c(column.nullable ? 'yes' : 'no')}</TableCell>
                                            <TableCell className="whitespace-normal">{column.comment ?? '—'}</TableCell>
                                        </TableRow>
                                    ))}
                                </TableBody>
                            </Table>
                        </div>
                    )}
                </>
            )}
        </details>
    );
}

function objectTitle(t: KnowledgeTarget, connectionName?: string) {
    return t.table || t.schema || t.database || connectionName || t.connectionId;
}

function Children({ model, target, onSelect }: ObjectProps & { model: ObjectModel }) {
    const d = useTranslations('ObjectDetail');
    const t = useTranslations('Dictionary');
    const exp = useTranslations('Experience');
    const index = useObjectIndex(target.connectionId, model.id);
    if (!index.data) return index.isError ? <p role="alert">{d('unavailable')}</p> : <DelayedLoader />;
    const parent = objectKey(target);
    const tables = new Map<string, number>();
    for (const item of index.data) {
        if (!item.target.table) continue;
        for (const ancestor of objectParents(item.target)) {
            const key = objectKey(ancestor);
            tables.set(key, (tables.get(key) ?? 0) + 1);
        }
    }
    const children = index.data.filter(row => {
        const parents = objectParents(row.target);
        return parents.length && objectKey(parents[parents.length - 1]) === parent;
    });
    const databases = objectKind(target) === 'connection' && children.every(row => objectKind(row.target) === 'database');
    const showCount = children.some(row => !row.target.table);
    return (
        <section className="space-y-2 border-t pt-4">
            <h3 className="font-semibold">
                {databases ? exp('databases') : d('children')} <span className="font-normal text-muted-foreground">{children.length}</span>
            </h3>
            {!children.length ? (
                <p className="text-muted-foreground">{d('noChildren')}</p>
            ) : (
                <Table>
                    <TableHeader>
                        <TableRow>
                            <TableHead>{t('name')}</TableHead>
                            {!databases && <TableHead>{t('type')}</TableHead>}
                            <TableHead>{t('documentation')}</TableHead>
                            {showCount && <TableHead className="text-right">{exp('linked')}</TableHead>}
                        </TableRow>
                    </TableHeader>
                    <TableBody>
                        {children.map(({ target: child, hasDocument }) => (
                            <TableRow key={objectKey(child)}>
                                <TableCell className="max-w-64">
                                    <button className="flex w-full items-center gap-2 text-left whitespace-normal hover:underline" onClick={() => onSelect?.(child)}>
                                        <ChevronRight className="size-4 shrink-0" />
                                        <span className="break-all">{objectTitle(child)}</span>
                                    </button>
                                </TableCell>
                                {!databases && <TableCell>{t(objectKind(child))}</TableCell>}
                                <TableCell className={hasDocument ? '' : 'text-muted-foreground'}>{t(hasDocument ? 'documented' : 'unwritten')}</TableCell>
                                {showCount && <TableCell className="text-right tabular-nums">{child.table ? '—' : (tables.get(objectKey(child)) ?? 0)}</TableCell>}
                            </TableRow>
                        ))}
                    </TableBody>
                </Table>
            )}
        </section>
    );
}

function LearnedExperience({ target, knowledgeModelId }: ObjectScope) {
    const t = useTranslations('Experience');
    const { rows } = useCandidates({ target, connectionId: target.connectionId, knowledgeModelId });
    if (!rows.length) return null;
    return (
        <section className="space-y-2 border-t pt-4" data-testid="learned-experience">
            <h3 className="flex items-center gap-2 font-semibold">
                <Sparkles className="size-4 text-primary" />
                {t('title')}
                <span className="font-normal text-muted-foreground">{rows.length}</span>
            </h3>
            <p className="text-xs text-muted-foreground">{t('private')}</p>
            <div className="divide-y">
                {rows.map(candidate => (
                    <CandidateCard key={candidate.id} candidate={candidate} embedded />
                ))}
            </div>
        </section>
    );
}

function ObjectHeader({ target, model, connectionName, missing }: ObjectProps) {
    const d = useTranslations('ObjectDetail');
    const { organization } = useParams<{ organization: string }>();
    const name = objectTitle(target, connectionName);
    const path = [connectionName || target.connectionId, target.catalog, target.database, target.schema, target.table].filter(Boolean);
    return (
        <header className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                        <h2 className="break-all text-xl font-semibold">{name}</h2>
                        <span className="rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">{d(`kind.${objectKind(target)}`)}</span>
                    </div>
                    <p className="mt-1 break-all text-xs text-muted-foreground">{path.join(' / ')}</p>
                </div>
                <Link href={objectSourceUrl(organization, target, model?.id)} prefetch={false} className="inline-flex items-center gap-1 text-sm hover:underline">
                    {d('openSource')}
                    <ExternalLink className="size-3.5" />
                </Link>
            </div>
            {missing && (
                <p className="flex items-center gap-2 text-sm text-destructive" role="status">
                    <TriangleAlert className="size-4" />
                    {d('missing')}
                </p>
            )}
        </header>
    );
}

export function ObjectKnowledgeView(props: ObjectProps) {
    const client = useObjectClient(props.target.connectionId);
    const m = useTranslations('Memory');
    if (!client.enabled || (props.model && !client.canRead))
        return (
            <p role="status" className="text-sm text-muted-foreground">
                {m('unavailable')}
            </p>
        );
    return <ObjectBody key={JSON.stringify([...client.key, props.model?.id, objectKey(props.target)])} {...props} canWrite={client.canWrite} />;
}

function ObjectBody(props: ObjectProps & { canWrite: boolean }) {
    const m = useTranslations('Memory');
    const { target, model, canWrite, initialEdit, context } = props;
    const knowledgeModelId = model?.id ?? null;
    const query = useObjectKnowledge({ target, knowledgeModelId });
    if (query.isError)
        return (
            <p role="alert" className="text-sm text-destructive">
                {m('unavailable')}
            </p>
        );
    if (!query.data) return <DelayedLoader label={m('loading')} />;
    const { document, previousDocument, memories } = query.data;
    return (
        <div className="min-w-0 space-y-5 text-sm" data-testid="object-knowledge">
            <div className="flex flex-wrap items-start justify-end gap-2">
                {context !== 'data-source' && (
                    <div className="min-w-0 flex-1">
                        <ObjectHeader {...props} />
                    </div>
                )}
                <ObjectMemories {...props} memories={memories} />
            </div>
            {model && (
                <ObjectDocumentation
                    target={target}
                    knowledgeModelId={model.id}
                    document={document}
                    previousDocument={previousDocument}
                    canWrite={canWrite}
                    initialEdit={initialEdit}
                />
            )}
            {model && context !== 'data-source' && (target.table ? <SourceColumns target={target} knowledgeModelId={model.id} /> : <Children {...props} model={model} />)}
            <LearnedExperience target={target} knowledgeModelId={knowledgeModelId} />
        </div>
    );
}
