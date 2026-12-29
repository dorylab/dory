'use client';

import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import type { MemorySuggestion } from '@dory/shared/types/knowledge-memory';
import { useCurrentOrganizationAccess } from '@/app/(app)/[organization]/components/organization-context';
import { MemorySuggestionCard } from './memory-suggestion';

type Feedback = {
    organizationId: string;
    userId: string;
    messageId: string;
    connectionId: string;
    suggestion?: MemorySuggestion;
    choices?: { name: string; excerpt: string }[];
};

const key = ({ organizationId, userId, messageId }: Feedback) => ['memory-live', organizationId, userId, messageId];

// Transient SDK data never enters UIMessage.parts/metadata, resubmissions or history.
export function receiveMemoryFeedback(client: QueryClient, part: { type: string; data: unknown }) {
    if (part.type !== 'data-memory' || !part.data) return;
    const data = part.data as Feedback;
    if (!data.organizationId || !data.userId || !data.messageId || !data.connectionId) return;
    const queryKey = key(data);
    client.setQueryDefaults(['memory-live'], { gcTime: 60000 });
    client.setQueryData(queryKey, data);
}

export function MemoryFeedback({ messageId, connections }: { messageId: string; connections?: string[] }) {
    const access = useCurrentOrganizationAccess();
    const client = useQueryClient();
    const member = access.isSuccess ? access.data : null;
    const queryKey = ['memory-live', member?.organizationId, member?.userId, messageId];
    const query = useQuery<Feedback | null>({
        queryKey,
        enabled: false,
        gcTime: 0,
        queryFn: () => null,
    });
    const data = query.data;
    if (
        !member?.permissions.connection.read ||
        !member.permissions.data.read ||
        !data ||
        (connections && !connections.includes(data.connectionId)) ||
        (member.sourceScope && !member.sourceScope.read.includes(data.connectionId))
    )
        return null;
    return (
        <>
            {member.permissions.knowledge.read &&
                data.choices?.map(({ name, excerpt }) => (
                    <p key={name} className="break-words text-sm text-muted-foreground">
                        <strong>{name}</strong> · {excerpt}
                    </p>
                ))}
            {data.suggestion && <MemorySuggestionCard source="chat" suggestion={data.suggestion} onClose={() => client.setQueryData(queryKey, null)} />}
        </>
    );
}
