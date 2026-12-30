import { z } from 'zod';

import { chartPresentationSchema } from '@/lib/charts/schema';
import { refreshChatChart } from '@/lib/server/result-refresh';

import { defineWebAction } from '../../define-web-action';
import { readArtifact, readConnection, readData, writeWork } from '../../policies';

export const chatChartUpdateAction = defineWebAction({
    id: 'chat.chart.update',
    domain: 'chat',
    kind: 'command',
    risk: 'low',
    desktopAuth: 'local-workspace',
    actors: ['user'],
    permissions: writeWork,
    inputSchema: z
        .object({
            sessionId: z.string().min(1),
            messageId: z.string().min(1),
            toolCallId: z.string().min(1),
            expectedVersion: z.number().int().nonnegative(),
            presentation: chartPresentationSchema.nullable(),
        })
        .strict(),
    outputSchema: z.object({ version: z.number().int(), presentation: chartPresentationSchema.nullable() }),
    handler: (ctx, input) => ctx.services.db.chat.updateChartPresentation({ organizationId: ctx.organizationId, userId: ctx.userId, ...input }),
});
export const chatChartRefreshAction = defineWebAction({
    id: 'chat.chart.refresh',
    domain: 'chat',
    kind: 'command',
    risk: 'low',
    desktopAuth: 'local-workspace',
    actors: ['user'],
    permissions: [...writeWork, ...readArtifact, ...readConnection, ...readData],
    inputSchema: z
        .object({
            sessionId: z.string().min(1),
            messageId: z.string().min(1),
            toolCallId: z.string().min(1),
            expectedVersion: z.number().int().nonnegative(),
            artifactId: z.string().min(1),
            confirm: z.string().min(1).max(8192).optional(),
        })
        .strict(),
    outputSchema: z.custom<Awaited<ReturnType<typeof refreshChatChart>>>(),
    handler: refreshChatChart,
});
export const chatActions = [chatChartUpdateAction, chatChartRefreshAction];
