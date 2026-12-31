import type { ChatCompletion } from '@dory/shared/types/chat-completion';
import { isPluginConnection } from '@getdory/app-protocol';
import type { FileUIPart } from 'ai';
import { z } from 'zod';

const name = z.string().min(1).max(512);
export const chatReferenceSchema = z.discriminatedUnion('kind', [
    z.object({
        kind: z.literal('table'),
        connectionId: name.refine(id => !isPluginConnection(id), 'Select the plugin in Work sources instead of attaching a SQL table.'),
        database: name,
        schema: z.string().max(512).nullable(),
        table: name,
        title: name,
    }),
    z.object({
        kind: z.literal('report'),
        id: name,
        title: name,
        revision: z.number().int().positive().optional(),
        version: z.number().int().positive().optional(),
        visualId: name.optional(),
        visualTitle: name.optional(),
        visualMode: z.enum(['ask', 'edit']).optional(),
        layout: z.enum(['document', 'dashboard', 'slides']).optional(),
    }),
    z.object({ kind: z.literal('artifact'), id: name, title: name }),
]);
export const chatContextSchema = z.object({
    references: z.array(chatReferenceSchema).max(20).default([]),
    mentionSpans: z
        .array(z.object({ start: z.number().int().nonnegative(), end: z.number().int().positive(), referenceKey: z.string().min(1).max(4096) }))
        .max(200)
        .optional(),
    outputIntent: z.enum(['answer', 'report']).default('answer'),
    sourceMessageId: name.optional(),
    sqlHandoffId: name.optional(),
});
export type ChatReference = z.infer<typeof chatReferenceSchema>;
export type ChatContext = z.infer<typeof chatContextSchema>;
export type MentionSpan = NonNullable<ChatContext['mentionSpans']>[number];
export type ChatSubmission = Partial<ChatContext> & {
    candidateChoice?: { responseId: string; id: string; expectedRevision: number; choice: import('@dory/shared/types/knowledge-candidate').CandidateChoice };
    retryWriteRequestId?: string;
    queued?: boolean;
    regenerateMessageId?: string;
    branchFrom?: import('@dory/shared/types/work-turn').WorkBranchSource;
    writeChoice?: import('@dory/shared/types/work-write').WorkWriteChoice;
    text: string;
    files: FileUIPart[];
    id?: string;
};
export type ChatMetadata = Partial<ChatContext> & {
    candidateReview?: { knowledgeModelId: string | null; waiting?: boolean };
    requestId?: string;
    agentRunId?: string;
    branchFrom?: import('@dory/shared/types/work-turn').WorkBranchSource;
    clarifications?: { label: string; answer: string }[];
    steering?: { id: string; text: string };
    userMessageId?: string;
    resumeUserMessageId?: string;
    reportDocumentId?: string;
    reportRevision?: number;
    reportVersion?: number;
    completion?: ChatCompletion;
    reportSave?: { status: 'saved' | 'failed' | 'pending_review'; error?: string };
};

export function referenceKey(reference: ChatReference): string {
    return reference.kind === 'table'
        ? JSON.stringify([reference.kind, reference.connectionId, reference.database, reference.schema, reference.table])
        : reference.kind === 'report' && reference.revision
          ? `report:${reference.id}:v${reference.revision}${reference.visualId ? `:${reference.visualId}:${reference.visualMode}` : ''}`
          : `${reference.kind}:${reference.id}`;
}
