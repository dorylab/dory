import { guestTrialEnabled } from '@/lib/ai/guest-trial/policy';
import { publicHostedModelNames } from '@/lib/server/organization-ai-providers/public-models';

export const runtime = 'nodejs';

export async function GET() {
    if (!guestTrialEnabled()) return new Response(null, { status: 404 });
    const models = await publicHostedModelNames();
    return Response.json({ models }, { headers: { 'Cache-Control': 'public, max-age=300' } });
}
