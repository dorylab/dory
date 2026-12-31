'use client';

import type { KnowledgeObjectIndex, KnowledgeTarget, ObjectDocument, ObjectKnowledge, ObjectMemory } from '@dory/shared/types/knowledge-object';
import { objectKind } from '@dory/shared/types/knowledge-object';
import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { createSerializer, parseAsString } from 'nuqs';

import { executeActionClient } from '@/lib/actions/client';
import { buildExplorerBasePath, buildExplorerDatabasePath, buildExplorerObjectPath, buildExplorerSchemaPath } from '@/lib/explorer/build-path';

import { privateOptions, useMemoryClient } from './memory-client';

export type ObjectModel = { id: string; name: string };
export type ObjectScope = { target: KnowledgeTarget; knowledgeModelId: string | null };

export function objectName({ catalog, database, schema, table, connectionId }: KnowledgeTarget) {
    return [catalog, database, schema, table].filter(Boolean).join('.') || connectionId;
}

const sourceLink = createSerializer({ knowledgeBase: parseAsString });
export function objectSourceUrl(organization: string, target: KnowledgeTarget, modelId?: string) {
    const base = { organization, connectionId: target.connectionId, catalog: target.catalog ?? undefined };
    if (target.table) {
        const href = buildExplorerObjectPath(base, {
            database: target.database,
            schema: target.schema ?? undefined,
            objectKind: objectKind(target) === 'view' ? 'view' : 'table',
            name: target.table,
        });
        return sourceLink(href, { knowledgeBase: modelId ?? null });
    }
    if (target.schema) return buildExplorerSchemaPath(base, target.database, target.schema);
    if (target.database) return buildExplorerDatabasePath(base, target.database);
    return buildExplorerBasePath(base);
}

export function useObjectClient(connectionId: string) {
    const client = useMemoryClient(connectionId);
    const { options, permissions, enabled } = client;
    const key = ['knowledge-objects', ...client.key.slice(1)] as const;
    return { key, options, enabled, canRead: Boolean(enabled && permissions?.knowledge.read), canWrite: Boolean(enabled && permissions?.knowledge.write) };
}

export function useObjectModels(connectionId: string) {
    const client = useObjectClient(connectionId);
    return useQuery({
        ...privateOptions,
        networkMode: 'always',
        queryKey: [...client.key, 'models'],
        enabled: client.canRead,
        queryFn: async ({ signal }) => {
            const { models } = await executeActionClient<{ models: ObjectModel[] }>('knowledge.list', { connectionId }, { ...client.options, signal });
            return models.map(({ id, name }) => ({ id, name }));
        },
    });
}

export type AvailableModel = ObjectModel & { linked: boolean; connected: boolean };
export function useObjectBindings(target: KnowledgeTarget) {
    const client = useObjectClient(target.connectionId);
    return useQuery({
        ...privateOptions,
        networkMode: 'always',
        queryKey: [...client.key, 'bindings', target],
        enabled: client.canRead,
        queryFn: async ({ signal }) => (await executeActionClient<{ models: AvailableModel[] }>('knowledge.objectModels', { target }, { ...client.options, signal })).models,
    });
}

async function refreshObject(cache: QueryClient, key: readonly unknown[], modelId: string | null, files: boolean) {
    const invalidate = (queryKey: readonly unknown[]) => cache.invalidateQueries({ queryKey });
    await Promise.all([
        invalidate([...key, 'content']),
        invalidate([...key, 'bindings']),
        invalidate(['knowledge-directory-search']),
        ...(files && modelId
            ? [invalidate(['knowledge-model', modelId, 'knowledge-sources']), invalidate(['knowledge-model', modelId, 'directory']), invalidate(['knowledge-models'])]
            : []),
    ]);
}

type MembershipChange = { type: 'add'; targets: KnowledgeTarget[] } | { type: 'remove'; target: KnowledgeTarget; personal?: boolean };
export function useObjectMembership(connectionId: string, knowledgeModelId: string) {
    const cache = useQueryClient();
    const { key, options } = useObjectClient(connectionId);
    return useMutation({
        retry: false,
        gcTime: 0,
        networkMode: 'always',
        mutationFn: (change: MembershipChange) =>
            change.type === 'add'
                ? executeActionClient<boolean>('knowledge.addObjects', { connectionId, knowledgeModelId, targets: change.targets }, options)
                : executeActionClient<boolean>('knowledge.removeObject', { knowledgeModelId, target: change.target, personal: change.personal }, options),
        onSettled: (_result, _error, change) => refreshObject(cache, key, knowledgeModelId, change.type === 'remove'),
    });
}

export function useObjectIndex(connectionId: string, knowledgeModelId: string) {
    const client = useObjectClient(connectionId);
    return useQuery({
        ...privateOptions,
        networkMode: 'always',
        queryKey: [...client.key, 'content', knowledgeModelId, 'index'],
        enabled: client.canRead,
        queryFn: ({ signal }) => executeActionClient<KnowledgeObjectIndex[]>('knowledge.listObjects', { connectionId, knowledgeModelId }, { ...client.options, signal }),
    });
}

export function useObjectKnowledge({ target, knowledgeModelId }: ObjectScope) {
    const client = useObjectClient(target.connectionId);
    return useQuery({
        ...privateOptions,
        networkMode: 'always',
        queryKey: [...client.key, 'content', knowledgeModelId, 'object', target],
        enabled: knowledgeModelId ? client.canRead : client.enabled,
        queryFn: ({ signal }) => executeActionClient<ObjectKnowledge>('knowledge.readObject', { target, knowledgeModelId }, { ...client.options, signal }),
    });
}

type Change =
    | { type: 'document'; text: string; expectedRevision: number | null }
    | { type: 'relink' | 'deleteDocument'; document: ObjectDocument }
    | { type: 'memory'; visibility?: ObjectMemory['visibility']; text: string; modelId: string | null; memory?: ObjectMemory; requestId: string; origin?: ObjectMemory['origin'] }
    | { type: 'delete'; memory: ObjectMemory };

export function useChangeObject({ target, knowledgeModelId }: ObjectScope) {
    const cache = useQueryClient();
    const { options, key } = useObjectClient(target.connectionId);
    return useMutation({
        retry: false,
        gcTime: 0,
        networkMode: 'always',
        mutationFn: async (change: Change) => {
            if (change.type === 'document') {
                return executeActionClient<ObjectDocument>(
                    'knowledge.saveObjectDocument',
                    { knowledgeModelId, target, contentText: change.text, expectedRevision: change.expectedRevision },
                    options,
                );
            }
            if ('document' in change) {
                return executeActionClient<boolean>(
                    change.type === 'relink' ? 'knowledge.relinkObjectDocument' : 'knowledge.deleteObjectDocument',
                    { target, knowledgeModelId, sourceId: change.document.sourceId, expectedRevision: change.document.revision },
                    options,
                );
            }
            const { memory } = change;
            if (change.type === 'delete') {
                return executeActionClient<boolean>(
                    'knowledge.deleteObjectMemory',
                    {
                        id: change.memory.id,
                        visibility: change.memory.visibility,
                        target,
                        knowledgeModelId: change.memory.knowledgeModelId,
                        expectedRevision: change.memory.revision,
                    },
                    options,
                );
            }
            return executeActionClient<ObjectMemory>(
                'knowledge.saveObjectMemory',
                {
                    ...(memory && { id: memory.id, previousKnowledgeModelId: memory.knowledgeModelId }),
                    target,
                    knowledgeModelId: change.modelId,
                    text: change.text,
                    visibility: change.visibility ?? memory?.visibility,
                    origin: memory?.origin ?? change.origin ?? 'manual',
                    requestId: change.requestId,
                    expectedRevision: memory?.revision ?? null,
                },
                options,
            );
        },
        // A scope edit can affect every knowledge base linked to this connection.
        onSettled: (_result, _error, change) => refreshObject(cache, key, knowledgeModelId, change.type === 'document' || 'document' in change),
    });
}
