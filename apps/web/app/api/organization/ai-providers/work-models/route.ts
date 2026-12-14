import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import { z } from 'zod';
import { withOrganizationPermission } from '@/app/api/utils/with-organization-handler';
import { configureWorkModels, listWorkProviders } from '@/lib/server/work-model-selection';

const catalog = z.object({
    configId: z.string().min(1).max(160),
    provider: z.string().min(1).max(80),
    models: z
        .array(z.object({ id: z.string().trim().min(1).max(200), label: z.string().trim().min(1).max(120) }))
        .min(1)
        .max(100)
        .refine(models => new Set(models.map(model => model.id)).size === models.length, 'Duplicate model ID.')
        .nullable(),
});

export const GET = withOrganizationPermission('aiSettings.manage', async ({ db, organizationId }) => Response.json(await listWorkProviders(db, organizationId)));

export const PATCH = withOrganizationPermission('aiSettings.manage', async ({ req, db, organizationId }) => {
    const parsed = catalog.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return Response.json({ error: parsed.error.issues[0].message }, { status: 400 });
    const { configId, provider, models } = parsed.data;
    try {
        await configureWorkModels(db, organizationId, configId, provider, models);
        return Response.json({ models });
    } catch (error) {
        if (error instanceof DatabaseError) return Response.json({ error: error.message }, { status: error.code });
        throw error;
    }
});
