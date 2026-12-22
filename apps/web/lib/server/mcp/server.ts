import { resolveWriteTurn } from '../work-write-turn';
import { getDBService } from '@dory/database';
import { handleDoryMcpRequest as handleDoryMcpCoreRequest } from '@dory/server-core/mcp';
import type { McpAuthContext } from './auth';

export async function handleDoryMcpRequest(req: Request, context: McpAuthContext): Promise<Response> {
    return handleDoryMcpCoreRequest(req, {
        db: await getDBService(),
        auth: context,
        workWrite:
            context.principalType === 'service'
                ? undefined
                : resolveWriteTurn(
                      {
                          userId: context.userId,
                          organizationId: context.organizationId,
                          workId: req.headers.get('x-dory-agent-work-id') ?? '',
                          requestId: req.headers.get('x-dory-agent-request-id') ?? '',
                      },
                      req.headers.get('x-dory-work-write-grant'),
                  ),
        requestOrigin: context.requestOrigin ?? null,
        workspaceOrigin: context.workspaceOrigin ?? null,
    });
}
