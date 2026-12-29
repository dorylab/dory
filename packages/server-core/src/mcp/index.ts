import { newEntityId } from '@dory/shared/id';
import { chatActionId, runChatStageAction } from '../../../../apps/web/lib/server/chat-checkpoints';
import { pluginWriteInput } from '@dory/app-host/work-agent';
import { workImportInput, workWriteInput } from '@dory/drivers/work-writes';
import type { Readable, Writable } from 'node:stream';
import { normalizeLocale } from '@dory/i18n/locale-storage';
import type { Locale } from '@dory/i18n/routing';
import type { DBService } from '@dory/database';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';

import type { WorkWriteTurn } from '../../../../apps/web/lib/actions/server/types';
import { getPublicDoryMcpTools, mcpRetryField, structuredMcpFacadeError, structuredMcpFacadeResult } from '../../../../apps/web/lib/server/mcp/facade-tools';
import { createHeadlessActionContext } from '../runtime';
import { buildDoryMcpAuthContextForTokenRecord, type DoryMcpAuthContext } from '../tokens';
import { waitForInputClose } from './stdio-lifecycle';

const SERVER_VERSION = '0.12.2';

export type DoryMcpServerContext = {
    db: DBService;
    locale?: Locale;
    agentTurn?: { workId: string; requestId: string };
    workWrite?: WorkWriteTurn;
    auth: DoryMcpAuthContext;
    requestOrigin?: string | null;
    workspaceOrigin?: string | null;
};

type DoryMcpStdioOptions = {
    stdin?: Readable;
    stdout?: Writable;
    tokenHash?: string;
};

export function createDoryMcpServer(context: DoryMcpServerContext, stdio?: DoryMcpStdioOptions) {
    const server = new McpServer({
        name: 'dory',
        version: SERVER_VERSION,
    });
    const write = context.workWrite?.database;
    const plugin = context.workWrite?.plugin;
    const turn = context.agentTurn;
    if (turn) {
        const submit = (toolName: string, execute: (input: unknown) => Promise<unknown>) => async (raw: unknown) => {
            const { retryOf, ...input } = raw as Record<string, unknown> & { retryOf?: string };
            const toolCallId = newEntityId();
            const activityEventId = chatActionId(turn.workId, turn.requestId, toolCallId);
            const { userId, organizationId } = context.auth;
            const result = await runChatStageAction({ ...turn, db: context.db, userId, organizationId, toolName, toolCallId, retryOf, input }, () => execute(input));
            return { content: [{ type: 'text' as const, text: JSON.stringify({ ...(result as object), activityEventId }) }] };
        };
        if (write)
            server.registerTool(
                'dory_work_write',
                {
                    description: write.description,
                    inputSchema: (write.importOnly ? workImportInput : workWriteInput).extend(mcpRetryField),
                },
                submit(write.importOnly ? 'workImport' : 'workWrite', write.execute),
            );
        if (plugin)
            server.registerTool(
                'dory_plugin_write',
                { description: plugin.description, inputSchema: pluginWriteInput.extend(mcpRetryField) },
                submit('pluginWrite', plugin.execute),
            );
    }
    const tools = getPublicDoryMcpTools(context.locale, Boolean(context.agentTurn || (stdio && !stdio.tokenHash)));

    for (const tool of tools) {
        if (context.agentTurn && !context.workWrite && tool.name === 'dory_write') continue;
        server.registerTool(
            tool.name,
            {
                title: tool.title,
                description: tool.description,
                inputSchema: tool.inputSchema as any,
                outputSchema: tool.outputSchema as any,
                annotations: tool.annotations,
            },
            async (input: unknown) => {
                try {
                    let auth = context.auth;
                    // HTTP authenticates each request. A long-lived stdio client must
                    // recheck token revocation, membership and grants on each page.
                    if (tool.name === 'dory_read_memory' && stdio?.tokenHash) {
                        const record = await context.db.mcp.getActiveTokenByHash(stdio.tokenHash);
                        if (!record || record.id !== auth.tokenId || record.organizationId !== auth.organizationId)
                            throw Object.assign(new Error('MCP token is unavailable.'), { code: 'MCP_INVALID_TOKEN', status: 401 });
                        auth = await buildDoryMcpAuthContextForTokenRecord(context.db, record);
                    }
                    const ctx = createHeadlessActionContext({
                        db: context.db,
                        locale: context.locale ?? normalizeLocale(await context.db.userPreferences.getLocale(context.auth.userId)),
                        auth,
                        requestOrigin: context.requestOrigin ?? null,
                        workspaceOrigin: context.workspaceOrigin ?? null,
                    });
                    if (context.agentTurn) {
                        ctx.services.agentTurn = { ...context.agentTurn, responseMessageId: `msg_${context.agentTurn.requestId}` };
                        ctx.services.workGrant = context.workWrite?.grant;
                        if (write && !write.importOnly) ctx.services.workWrite = write.execute;
                    }
                    return structuredMcpFacadeResult(await tool.execute(ctx, input ?? {}));
                } catch (error) {
                    return structuredMcpFacadeError(error);
                }
            },
        );
    }

    return server;
}

export async function handleDoryMcpRequest(req: Request, context: DoryMcpServerContext): Promise<Response> {
    const workId = req.headers.get('x-dory-agent-work-id');
    const requestId = req.headers.get('x-dory-agent-request-id');
    const locale = context.locale ?? normalizeLocale(await context.db.userPreferences.getLocale(context.auth.userId));
    const server = createDoryMcpServer({ ...context, locale, agentTurn: workId && requestId ? { workId, requestId } : context.agentTurn });
    const transport = new WebStandardStreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
    });
    await server.connect(transport);
    try {
        return await transport.handleRequest(req);
    } finally {
        await server.close().catch(() => undefined);
    }
}

export async function handleDoryMcpHttpRequest(req: Request, context: DoryMcpServerContext): Promise<Response> {
    return handleDoryMcpRequest(req, context);
}

export async function serveDoryMcpStdio(context: DoryMcpServerContext, options: DoryMcpStdioOptions = {}) {
    const server = createDoryMcpServer(context, options);
    const stdin = options.stdin ?? process.stdin;
    const stdout = options.stdout ?? process.stdout;
    const transport = new StdioServerTransport(stdin, stdout);
    await server.connect(transport);

    try {
        await waitForInputClose(stdin);
    } finally {
        await server.close().catch(() => undefined);
    }
}
