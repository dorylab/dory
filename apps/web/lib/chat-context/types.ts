import type { ChatCompletion } from '@dory/shared/types/chat-completion';
import { isPluginConnection } from '@getdory/app-protocol';
import type { FileUIPart } from 'ai';
import { z } from 'zod';

const name = z.string().min(1).max(512);
export const reportVisualSelectionSchema = z.object({
    filters: z
        .array(z.object({ column: name, values: z.array(z.string().max(512)).max(100), from: z.string().max(32).optional(), through: z.string().max(32).optional() }))
        .max(20)
        .optional(),
    point: z.object({ column: name, value: z.union([z.string().max(512), z.number().finite(), z.boolean(), z.null()]) }).optional(),
    pageId: name.optional(),
    placementId: name.optional(),
});
export const promptDraftSchema = z.object({ id: name, baseRevision: z.number().int().positive(), revision: z.number().int().positive() });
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
        selection: reportVisualSelectionSchema.optional(),
        workingDraft: promptDraftSchema.optional(),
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
    queued?: boolean;
    regenerateMessageId?: string;
    branchFrom?: import('@dory/shared/types/work-turn').WorkBranchSource;
    writeChoice?: import('@dory/shared/types/work-write').WorkWriteChoice;
    text: string;
    files: FileUIPart[];
    id?: string;
};
export type ChatMetadata = Partial<ChatContext> & {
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
