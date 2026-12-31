'use client';

import { useMemo, useState } from 'react';
import { objectKey, objectKind, objectParents, type KnowledgeObjectIndex, type KnowledgeTarget } from '@dory/shared/types/knowledge-object';
import { skipToken, useQueries, type UseQueryResult } from '@tanstack/react-query';

import { executeActionClient } from '@/lib/actions/client';
import { privateOptions } from '@/components/knowledge/memory-client';
import { useCurrentOrganizationAccess } from '../components/organization-context';

import type { KnowledgeModelView } from './knowledge-page.client';

export type DictionarySource = KnowledgeModelView['dataSources'][number];
export type DictionaryNode = KnowledgeObjectIndex & { key: string; name: string; missing: boolean; children: DictionaryNode[] };

export function objectLabel(target: KnowledgeTarget, connection: string) {
    return target.table ?? target.schema ?? ([target.catalog, target.database].filter(Boolean).join(' / ') || connection);
}

function combineIndex(results: UseQueryResult<KnowledgeObjectIndex[]>[]) {
    return {
        entries: results.flatMap(result => (result.isSuccess ? result.data : [])),
        pending: results.some(result => result.isPending),
        error: results.find(result => result.error)?.error,
    };
}

function buildTree(entries: KnowledgeObjectIndex[], sources: DictionarySource[], missing: string[]) {
    const absent = new Set(missing);
    const byId = new Map(sources.map(item => [item.connectionId, item]));
    const nodes = new Map<string, DictionaryNode>();
    const roots: DictionaryNode[] = [];
    let tables = 0;
    for (const entry of entries) {
        const { target } = entry;
        const source = byId.get(target.connectionId);
        if (!source) continue;
        const key = objectKey(target);
        if (nodes.has(key)) continue;
        nodes.set(key, { ...entry, key, missing: absent.has(key), name: objectLabel(target, source.name), children: [] });
        if (target.table) tables++;
    }
    for (const node of nodes.values()) {
        const parent = objectParents(node.target).at(-1);
        if (parent) nodes.get(objectKey(parent))?.children.push(node);
        else roots.push(node);
    }
    const order = (a: DictionaryNode, b: DictionaryNode) => a.name.localeCompare(b.name) || objectKind(a.target).localeCompare(objectKind(b.target));
    roots.sort(order);
    for (const node of nodes.values()) node.children.sort(order);
    return { nodes, roots, tables };
}

// Match the per-connection index query in object-client. A private entry must never outlive its user.
export function useDictionary(modelId: string, sources: DictionarySource[]) {
    const access = useCurrentOrganizationAccess();
    const member = access.isSuccess ? access.data : null;
    const visible = useMemo(() => {
        if (!member?.isMember || !member.permissions.knowledge.read || !member.permissions.connection.read || !member.permissions.data.read) return [];
        return sources.filter(source => !member.sourceScope || member.sourceScope.read.includes(source.connectionId));
    }, [member, sources]);
    const result = useQueries({
        queries: visible.map(({ connectionId }) => ({
            ...privateOptions,
            networkMode: 'always' as const,
            queryKey: ['knowledge-objects', member?.organizationId, member?.userId, connectionId, undefined, 'content', modelId, 'index'],
            queryFn: ({ signal }: { signal: AbortSignal }) =>
                executeActionClient<KnowledgeObjectIndex[]>(
                    'knowledge.listObjects',
                    { connectionId, knowledgeModelId: modelId },
                    { organizationId: member?.organizationId, currentConnectionId: connectionId, signal },
                ),
        })),
        combine: combineIndex,
    });
    const missing = useQueries({
        queries: visible.map(({ connectionId }) => ({ queryKey: ['dictionary-missing', member?.organizationId, member?.userId, modelId, connectionId], queryFn: skipToken })),
        combine: rows => rows.flatMap(row => (Array.isArray(row.data) ? row.data.filter((value): value is string => typeof value === 'string') : [])),
    });
    const tree = useMemo(() => buildTree(result.entries, visible, missing), [result.entries, visible, missing]);
    return { ...tree, sources: visible, pending: access.isPending || result.pending, error: access.error ?? result.error, canWrite: !!member?.permissions.knowledge.write };
}

export type Dictionary = ReturnType<typeof useDictionary>;

export function useBranches(selected?: KnowledgeTarget | null) {
    const [expanded, setExpanded] = useState(() => new Set(selected ? objectParents(selected).map(objectKey) : []));
    function toggle(key: string) {
        setExpanded(previous => {
            const next = new Set(previous);
            if (!next.delete(key)) next.add(key);
            return next;
        });
    }
    function reveal(targets: KnowledgeTarget[]) {
        const keys = targets.flatMap(target => objectParents(target).map(objectKey));
        setExpanded(previous => (keys.every(key => previous.has(key)) ? previous : new Set([...previous, ...keys])));
    }
    return { expanded, toggle, reveal };
}

export type Branches = ReturnType<typeof useBranches>;
