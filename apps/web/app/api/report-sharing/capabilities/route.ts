import { getRuntimeForServer } from '@dory/shared/runtime';
import { capabilities, responseHeaders } from '@/lib/server/report-sharing/protocol';

export function GET() {
    return getRuntimeForServer() === 'desktop' ? new Response(null, { status: 404, headers: responseHeaders }) : Response.json(capabilities, { headers: responseHeaders });
}
