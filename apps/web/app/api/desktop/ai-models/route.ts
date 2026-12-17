import { getRuntimeForServer } from '@dory/shared/runtime';
import { withUserHandler } from '@/app/api/utils/with-organization-handler';
import { fetchPublicModelNames } from '@/lib/server/organization-ai-providers/public-models';

export const runtime = 'nodejs';

export const GET = withUserHandler(async ({ req }) => {
    if (getRuntimeForServer() !== 'desktop') return new Response(null, { status: 404 });
    const models = await fetchPublicModelNames(req.signal);
    return Response.json({ models });
});
