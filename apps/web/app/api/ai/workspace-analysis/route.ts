import { getRuntimeForServer } from '@dory/shared/runtime';
import { withUserHandler } from '@/app/api/utils/with-organization-handler';
import { resolveCurrentOrganizationId } from '@/lib/auth/current-organization';
import { isAnonymousUser } from '@/lib/auth/anonymous-user';
import { isAiQuotaExceededError, toAiQuotaExceededResponse } from '@/lib/ai/usage-quota';
import { generateHostedWorkspaceAnalysis, resolveAnalysisBillingOrganization, workspaceAnalysisRequest } from '@/lib/ai/workspace-analysis';

export const runtime = 'nodejs';

export const POST = withUserHandler(async ({ req, session, db, userId }) => {
    if (getRuntimeForServer() === 'desktop') return new Response(null, { status: 404 });
    if (isAnonymousUser(session?.user)) return new Response('Sign in to use Dory hosted AI.', { status: 401 });
    const input = workspaceAnalysisRequest.safeParse(await req.json().catch(() => null));
    if (!input.success) return new Response('Invalid analysis request.', { status: 400 });
    const organizationId = await resolveAnalysisBillingOrganization(db, userId, resolveCurrentOrganizationId(session));
    if (!organizationId) return new Response('No active billing workspace for Dory hosted AI.', { status: 403 });
    try {
        const text = await generateHostedWorkspaceAnalysis(input.data, { organizationId, userId });
        return Response.json({ text });
    } catch (error) {
        if (isAiQuotaExceededError(error)) return toAiQuotaExceededResponse(error);
        throw error;
    }
});
