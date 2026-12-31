'use client';

import { newEntityId } from '@dory/shared/id';
import type { MemoryDocument } from '@dory/shared/types/knowledge-memory';
import { useQuery, useQueryClient } from '@tanstack/react-query';

import { executeActionClient } from '@/lib/actions/client';
import { useCurrentOrganizationAccess } from '@/app/(app)/[organization]/components/organization-context';

export const privateOptions = { networkMode: 'always', retry: false, gcTime: 0, refetchOnMount: 'always' } as const;

export function useMemoryClient(connectionId: string, snapshotSessionId?: string) {
    const client = useQueryClient();
    const access = useCurrentOrganizationAccess();
    const member = access.isSuccess ? access.data : undefined;
    const options = { organizationId: member?.organizationId, currentConnectionId: connectionId, snapshotSessionId };
    const enabled = !!(
        connectionId &&
        member?.isMember &&
        member.permissions.connection.read &&
        member.permissions.data.read &&
        (!member.sourceScope || member.sourceScope.read.includes(connectionId))
    );
    const key = ['knowledge-memory', options.organizationId, member?.userId, connectionId, snapshotSessionId];
    const refresh = async () => {
        await Promise.all([client.invalidateQueries({ queryKey: key }), client.invalidateQueries({ queryKey: ['knowledge-objects', ...key.slice(1), 'content'] })]);
    };
    const save = (contentText: string, expectedRevision: number | null, origin: 'manual' | 'learning' | 'suggestion') =>
        executeActionClient<MemoryDocument>('knowledge.saveMemory', { connectionId, expectedRevision, contentText, origin, requestId: newEntityId() }, options);
    return { key, enabled, options, refresh, save, connectionId, permissions: member?.permissions };
}

export type MemoryClient = ReturnType<typeof useMemoryClient>;

export function useMemoryDocument(client: MemoryClient, knowledgeModelId: string | null = null, revision?: number, enabled = true) {
    return useQuery({
        ...privateOptions,
        enabled: enabled && client.enabled,
        queryKey: [...client.key, 'document', knowledgeModelId, revision ?? 'latest'],
        queryFn: ({ signal }) =>
            executeActionClient<MemoryDocument | null>('knowledge.readMemory', { connectionId: client.connectionId, knowledgeModelId, revision }, { ...client.options, signal }),
    });
}
