'use client';

import { useQuery, type QueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { refreshCandidates } from './candidate-client';
import { useCurrentOrganizationAccess } from '@/app/(app)/[organization]/components/organization-context';

type Feedback = {
    organizationId: string;
    userId: string;
    messageId: string;
    connectionId: string | null;
    candidateId?: string;
    choices?: { name: string; excerpt: string }[];
    references?: { name: string; excerpt: string }[];
};

const key = ({ organizationId, userId, messageId }: Feedback) => ['memory-live', organizationId, userId, messageId];

// Transient SDK data never enters UIMessage.parts/metadata, resubmissions or history.
export function receiveMemoryFeedback(client: QueryClient, part: { type: string; data: unknown }) {
    if (part.type !== 'data-memory' || !part.data) return;
    const data = part.data as Feedback;
    if (!data.organizationId || !data.userId || !data.messageId) return;
    if (data.candidateId) void refreshCandidates(client, data.organizationId, data.userId);
    if (!data.connectionId || (!data.choices?.length && !data.references?.length)) return;
    const queryKey = key(data);
    client.setQueryDefaults(['memory-live'], { gcTime: 60000 });
    client.setQueryData(queryKey, data);
}

export function MemoryFeedback({ messageId, connections }: { messageId: string; connections?: string[] }) {
    const t = useTranslations('Memory');
    const access = useCurrentOrganizationAccess();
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
        !data?.connectionId ||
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
            {member.permissions.knowledge.read && !!data.references?.length && (
                <details className="text-sm text-muted-foreground">
                    <summary className="cursor-pointer">{t('objectReferences')}</summary>
                    {data.references.map(({ name, excerpt }, index) => (
                        <p className="break-words" key={index}>
                            <strong>{name}</strong> · {excerpt}
                        </p>
                    ))}
                </details>
            )}
        </>
    );
}
