import { mcpAuthErrorResponse } from '@dory/shared/utils/mcp-error-response';
import { NextResponse } from 'next/server';
import { getApiLocale, translateApi } from '@/app/api/utils/i18n';
import { authenticateMcpRequest } from '@/lib/server/mcp/auth';
import { handleDoryMcpRequest } from '@/lib/server/mcp/server';

export const runtime = 'nodejs';

export async function GET() {
    const locale = await getApiLocale();
    return NextResponse.json({ error: translateApi('Api.Mcp.StreamableGetDisabled', undefined, locale) }, { status: 405 });
}

export async function POST(req: Request) {
    const auth = await authenticateMcpRequest(req);
    if (!auth.ok) {
        return mcpAuthErrorResponse(req, auth.status, auth.message);
    }

    return handleDoryMcpRequest(req, auth.context);
}
