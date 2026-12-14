import { z } from 'zod';
import { SourceAccessError } from '@dory/database/postgres/impl/organization';
import { isDesktopRuntime } from '@dory/shared/runtime';
import { validCustomGrants, type OrganizationGrants } from '@dory/shared/types/organization';
import { sourceEnvironments } from '@dory/shared/types/source-scope';
import { withOrganizationMember } from '@/app/api/utils/with-organization-handler';

const ids = z.array(z.string().min(1).max(256)).max(500);
const rule = z
    .object({
        level: z.enum(['read', 'write']),
        connectionIds: ids,
        tagIds: ids,
        environments: z.array(z.enum(sourceEnvironments)).max(sourceEnvironments.length),
    })
    .refine(r => r.connectionIds.length + r.tagIds.length + r.environments.length > 0);
const policy = z.discriminatedUnion('mode', [
    z.object({ mode: z.literal('all') }),
    z.object({ mode: z.literal('none') }),
    z.object({ mode: z.literal('rules'), rules: z.array(rule).min(1).max(100) }),
]);
const changeSchema = z.discriminatedUnion('action', [
    z.object({
        action: z.literal('policy'),
        role: z.string().min(1).max(64),
        roleId: z.string().min(1).optional(),
        permission: z.custom<OrganizationGrants>(validCustomGrants).optional(),
        policy,
    }),
    z.object({ action: z.literal('createTag'), name: z.string().trim().min(1).max(64) }),
    z.object({ action: z.literal('deleteTag'), id: z.string().min(1) }),
    z.object({ action: z.literal('assignTags'), connectionId: z.string().min(1), tagIds: ids }),
]);

const handle = withOrganizationMember(async ({ req, db, access, userId, organizationId }) => {
    if (access?.role !== 'owner' && access?.role !== 'admin') return Response.json({ message: 'Forbidden' }, { status: 403 });
    if (req.nextUrl.searchParams.get('organizationId') !== organizationId) return Response.json({ message: 'Team changed' }, { status: 409 });
    if (req.method === 'GET') {
        const role = req.nextUrl.searchParams.get('role');
        if (!role) return Response.json(await db.organizations.sourceDirectory(organizationId));
        const [directory, rolePolicy] = await Promise.all([db.organizations.sourceDirectory(organizationId), db.organizations.getSourcePolicy(organizationId, role)]);
        return Response.json({ ...directory, policy: rolePolicy });
    }
    const change = changeSchema.safeParse(await req.json().catch(() => null));
    if (!change.success) return Response.json({ message: 'Invalid source access rule.' }, { status: 400 });
    try {
        await db.organizations.changeSourceAccess(organizationId, userId, change.data);
    } catch (error) {
        if (error instanceof SourceAccessError) return Response.json({ message: error.message }, { status: error.status });
        throw error;
    }
    return Response.json({ ok: true });
});

export const GET: typeof handle = req => (isDesktopRuntime() ? Promise.resolve(new Response(null, { status: 404 })) : handle(req));
export const POST = GET;
