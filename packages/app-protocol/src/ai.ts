import { z } from 'zod';

export const aiPermission = z.enum(['ai.models.read', 'ai.embed', 'ai.rerank']);
export type AiPermission = z.infer<typeof aiPermission>;
const label = z
    .string()
    .min(1)
    .max(512)
    .refine(value => value.trim().length > 0 && !value.includes('\0'));
const currentModel = { modelId: label, revision: label };
const query = {
    ...currentModel,
    table: label,
    version: z.int().positive(),
    text: z
        .string()
        .min(1)
        .max(8192)
        .refine(value => value.trim().length > 0),
};
const unique = (values: string[]) => new Set(values).size === values.length;
const fields = z.array(label).min(1).max(8).refine(unique);
const candidateK = z.int().min(1).max(200);
export const aiModelsSchema = z.strictObject({});
export const aiEmbedSchema = z.strictObject({ ...query, column: label });
// A guest cannot supply documents, arbitrary transport details, or identity.
// Only the host can materialize these IDs into a bounded text projection.
export const aiRerankSchema = z.strictObject({
    ...query,
    fields,
    rowIds: z
        .array(z.string().regex(/^(0|[1-9][0-9]{0,19})$/))
        .min(1)
        .max(200)
        .refine(unique),
});
export const aiAuthorizeSchema = z.discriminatedUnion('purpose', [
    aiEmbedSchema.extend({ purpose: z.literal('embedding') }),
    z.strictObject({ ...query, purpose: z.literal('rerank'), fields, candidateK }),
]);
export const retrievalModelSchema = z.strictObject({
    id: label,
    name: label,
    provider: label,
    model: label,
    purpose: z.enum(['embedding', 'rerank']),
    dimensions: z.int().min(1).max(65536).optional(),
    isDefault: z.boolean(),
    revision: label,
});
export type RetrievalModel = z.infer<typeof retrievalModelSchema>;
export type AiAuthorization = z.infer<typeof aiAuthorizeSchema>;
export type AiEmbed = z.infer<typeof aiEmbedSchema>;
export type AiRerank = z.infer<typeof aiRerankSchema>;
