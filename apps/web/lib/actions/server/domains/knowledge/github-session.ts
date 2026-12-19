import { z } from 'zod';

import { verifyGitHubConnectorState } from '@/lib/server/github-app';
import { reconnectDesktopGitHub } from '@/lib/server/github-desktop';
import { getKnowledgeConnectorSyncRunner } from '@/lib/server/knowledge-connector-sync';
import { defineWebAction } from '../../define-web-action';
import { writeKnowledge } from '../../policies';

export const githubSessionInput = z.object({
    knowledgeModelId: z.string().min(1),
    installationId: z.string().regex(/^\d+$/),
    connectionState: z.string().min(20),
});

export function assertGitHubSession(
    ctx: { organizationId: string; userId: string },
    input: z.infer<typeof githubSessionInput>,
    purpose: 'browse' | 'list' | 'reconnect' = 'browse',
) {
    const state = verifyGitHubConnectorState(input.connectionState);
    if (
        state.organizationId !== ctx.organizationId ||
        state.knowledgeModelId !== input.knowledgeModelId ||
        state.userId !== ctx.userId ||
        state.installationId !== input.installationId ||
        (purpose === 'browse' && state.desktopReconnect) ||
        (purpose === 'reconnect' && !state.desktopReconnect)
    ) {
        throw new Error('This GitHub connection session does not belong to the current workspace.');
    }
    return state;
}

export const reconnectGitHubConnectorAction = defineWebAction({
    id: 'knowledge.reconnectGitHubConnector',
    domain: 'knowledge',
    kind: 'command',
    risk: 'write',
    requiresConfirmation: false,
    permissions: writeKnowledge,
    scopes: ['knowledge:write'],
    actors: ['user'],
    audit: { allowInputFields: ['knowledgeModelId'] },
    inputSchema: githubSessionInput,
    outputSchema: z.object({ id: z.string() }),
    handler: async (ctx, input) => {
        if (!ctx.access.permissions.knowledge.manage) throw new Error('GitHub connector unavailable.');
        const result = await reconnectDesktopGitHub(ctx.services.db, assertGitHubSession(ctx, input, 'reconnect'));
        getKnowledgeConnectorSyncRunner(ctx.services.db).wake(ctx.services.defer);
        return result;
    },
});
