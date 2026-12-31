import { z } from 'zod';
import { getAgentExecutionTools } from '../agent-execution';
export { structuredMcpFacadeError, structuredMcpFacadeResult } from '../agent-execution';

// The SDK associates a correction in prepareStep. MCP needs an explicit event reference on the wire.
export const mcpRetryField = { retryOf: z.string().min(1).max(256).optional().describe('Only when correcting a failed call in a bound Work turn: its activityEventId.') };

export function getPublicDoryMcpTools(...args: Parameters<typeof getAgentExecutionTools>) {
    return getAgentExecutionTools(...args).map(tool => {
        if (['dory_create_work', 'dory_publish_progress', 'dory_finish_work'].includes(tool.name) || !(tool.inputSchema instanceof z.ZodObject)) return tool;
        return { ...tool, inputSchema: tool.inputSchema.safeExtend(mcpRetryField) };
    });
}
