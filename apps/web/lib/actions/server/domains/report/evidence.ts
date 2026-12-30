import { z } from 'zod';

import { refreshReportComponent } from '@/lib/server/result-refresh';
import { reportComponentSources, reportEvidenceCandidates } from '@/lib/server/work-documents';

import { defineWebAction } from '../../define-web-action';
import { readArtifact, readConnection, readData, readReport, writeReport } from '../../policies';

export const reportComponentRefreshAction = defineWebAction({
    id: 'report.component.refresh',
    domain: 'report',
    kind: 'command',
    risk: 'low',
    actors: ['user'],
    permissions: [...writeReport, ...readReport, ...readArtifact, ...readConnection, ...readData],
    inputSchema: z.object({ documentId: z.string().min(1), componentId: z.string().min(1), artifactId: z.string().min(1) }).strict(),
    outputSchema: z.custom<Awaited<ReturnType<typeof refreshReportComponent>>>(),
    handler: refreshReportComponent,
});

export const reportComponentSourcesAction = defineWebAction({
    id: 'report.component.sources',
    domain: 'report',
    kind: 'query',
    risk: 'read',
    inputSchema: z.object({ documentId: z.string().min(1), query: z.string().max(160).optional(), artifactId: z.string().min(1).optional() }),
    outputSchema: z.object({ rows: z.array(z.object({ id: z.string(), title: z.string() })) }),
    permissions: readReport,
    scopes: ['query:read'],
    actors: ['user'],
    handler: (ctx, input) => reportComponentSources(ctx.services.db, { organizationId: ctx.organizationId, userId: ctx.userId, ...input }),
});

export const reportEvidenceCandidatesAction = defineWebAction({
    id: 'report.evidence.candidates',
    domain: 'report',
    kind: 'query',
    risk: 'read',
    inputSchema: z.object({ documentId: z.string().min(1) }),
    outputSchema: z.object({ artifacts: z.array(z.object({ id: z.string(), title: z.string() })) }),
    permissions: readReport,
    scopes: ['query:read'],
    actors: ['user'],
    handler: (ctx, input) => reportEvidenceCandidates(ctx.services.db, { organizationId: ctx.organizationId, userId: ctx.userId, ...input }),
});
