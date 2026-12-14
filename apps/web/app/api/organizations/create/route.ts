import { isDesktopRuntime } from '@dory/shared/runtime';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { proxyAuthRequest, shouldProxyAuthRequest } from '@/lib/auth/auth-proxy';
import { isAnonymousUser } from '@/lib/auth/anonymous-user';
import { getAuth } from '@/lib/auth';
import { createProvisionedOrganization } from '@/lib/auth/organization-provisioning';
import { getSessionFromRequest } from '@/lib/auth/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const createOrganizationSchema = z.object({
    name: z.string().trim().min(1),
    slug: z.string().trim().min(1),
});

export async function POST(req: Request) {
    if (isDesktopRuntime()) return new Response(null, { status: 404 });
    if (shouldProxyAuthRequest()) return proxyAuthRequest(req);
    const session = await getSessionFromRequest();

    if (!session?.user?.id) {
        return NextResponse.json({ message: 'Unauthorized' }, { status: 401 });
    }

    if (isAnonymousUser(session.user)) {
        return NextResponse.json({ message: 'Sign in to create a team' }, { status: 403 });
    }

    const payload = await req.json().catch(() => null);
    const parsed = createOrganizationSchema.safeParse(payload);

    if (!parsed.success) {
        return NextResponse.json({ message: 'Invalid team name or slug' }, { status: 400 });
    }

    const organization = await createProvisionedOrganization({
        auth: await getAuth(),
        headers: req.headers,
        userId: session.user.id,
        name: parsed.data.name,
        slug: parsed.data.slug,
        provisioningKind: 'manual',
    });

    return NextResponse.json(organization);
}
