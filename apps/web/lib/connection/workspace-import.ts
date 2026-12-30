import { z } from 'zod';

const identitySchema = z.object({
    name: z.string().min(1),
    username: z.string().min(1),
    role: z.string().nullable().optional(),
    isDefault: z.boolean().optional(),
    database: z.string().nullable().optional(),
});

const sshSchema = z.object({
    enabled: z.boolean(),
    host: z.string().nullable().optional(),
    port: z.number().nullable().optional(),
    username: z.string().nullable().optional(),
    authMethod: z.string().nullable().optional(),
});

export const workspaceConnectionSchema = z.object({
    connection: z.object({
        type: z.string().min(1),
        engine: z.string().min(1),
        name: z.string().min(1),
        description: z.string().nullable().optional(),
        host: z.string().min(1),
        port: z.number().int().min(1).max(65535),
        httpPort: z.number().int().min(1).max(65535).nullable().optional(),
        database: z.string().nullable().optional(),
        options: z.string().optional(),
        environment: z.string().optional(),
        tags: z.string().optional(),
    }),
    identities: z.array(identitySchema).optional(),
    ssh: sshSchema.nullable().optional(),
});
