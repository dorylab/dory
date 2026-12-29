import type { Locale } from '@dory/i18n/routing';
import type { DBService } from '@dory/database';
import type { AnalysisScope } from '@dory/shared/types/work-document';
import { tool } from 'ai';
import { z } from 'zod';

import { resolveOrganizationAccess } from './authz';
import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import { workDraftSchema, workPatchSchema } from '@/lib/work-documents/schema';

import { assertProjectReport } from './work-project-context';
import { assertDocumentWrite, emptyWorkContent, patchWorkDocument, saveWorkDraft } from './work-documents';

function agentDocument(document: Awaited<ReturnType<DBService['workDocuments']['get']>>) {
    return {
        ...document,
        createdAt: document.createdAt.toISOString(),
        updatedAt: document.updatedAt.toISOString(),
        archivedAt: document.archivedAt?.toISOString() ?? null,
        editTarget: {
            field: document.content.format === 'restricted-mdx' ? 'content.body' : 'content.markdown',
            format: document.content.format ?? 'markdown',
            revision: document.revision,
        },
        content: {
            ...document.content,
            evidence: document.content.evidence.map(item => ({ ...item, rows: item.rows.slice(0, 10), truncated: item.truncated || item.rows.length > 10 })),
        },
    };
}
export function createWorkDocumentTools(options: {
    locale?: Locale;
    db: DBService;
    organizationId: string;
    userId: string;
    chatId: string;
    creationKey: string;
    requestId: string;
    scope: AnalysisScope;
    documentId?: string | null;
    reportReadOnly?: boolean;
    requireReport?: boolean;
    requireUpdate?: boolean;
    requireChart?: boolean;
    requiredVisualTypes?: Array<'chart' | 'metric' | 'table'>;
    requiredChartType?: 'bar' | 'line' | 'area' | 'pie';
    runId: () => Promise<string>;
}) {
    let currentId = options.documentId ?? null;
    let producedId: string | null = null;
    let producedRevision: number | undefined;
    let producedVersion: number | undefined;
    const remember = (document: Parameters<typeof agentDocument>[0]) => {
        producedId = document.id;

        return agentDocument(document);
    };
    const owner = { organizationId: options.organizationId, userId: options.userId };
    const isSaved = (document: Parameters<typeof agentDocument>[0]) => {
        if (options.requireUpdate && document.content.agentWrite?.requestId !== options.requestId) return false;
        if (
            options.requireChart &&
            !document.content.visuals.some(
                visual =>
                    Boolean(visual.chart) &&
                    (!options.requiredChartType || visual.chart?.type === options.requiredChartType) &&
                    document.content.agentWrite?.visualIds.includes(visual.id) &&
                    document.content.markdown.includes(`dory://visual/${visual.id}`),
            )
        )
            return false;
        return document.status === 'ready';
    };
    const assertActive = async () => {
        if (options.reportReadOnly) throw new DatabaseError('This request does not allow report changes.', 403);
        const workId = await options.runId();
        await options.db.works.assertChatTurn({ ...owner, workId, requestId: options.requestId });
        return workId;
    };
    function assertProjectTarget(id: string) {
        if (options.scope.projectId && id !== currentId && !options.scope.projectReportIds?.includes(id)) throw new DatabaseError('Choose the report in this Work first.', 403);
    }
    async function assertReportRead() {
        const access = await resolveOrganizationAccess(owner.organizationId, owner.userId);
        if (!access?.isMember || !access.permissions.report?.read) throw new DatabaseError('Report access denied.', 403);
    }
    return {
        currentId: () => producedId,
        currentRevision: () => producedRevision,
        currentVersion: () => producedVersion,
        targetId: () => currentId,
        required: () => Boolean(options.requireReport || options.requireUpdate || producedId),
        completionStatus: async (): Promise<'missing' | 'draft' | 'ready'> => {
            await assertReportRead();
            const id = currentId ?? (await options.db.workDocuments.findByCreationKey({ ...owner, creationKey: options.creationKey }))?.id;
            if (!id) return 'missing';
            const document = await options.db.workDocuments.agentView({ ...owner, requestId: options.requestId, documentId: id });
            return isSaved(document) ? 'ready' : 'draft';
        },
        assertReady: async () => {
            if (!options.requireReport && !options.requireUpdate && !producedId) return;
            await assertActive();
            await assertDocumentWrite(owner);
            if (!currentId && options.requireReport) {
                currentId = (await options.db.workDocuments.findByCreationKey({ ...owner, creationKey: options.creationKey }))?.id ?? null;
                if (!currentId) throw new Error('Create and save the requested report before completing this turn.');
                producedId = currentId;
            }
            if (!currentId) return;
            const completed = await options.db.workDocuments.completedAgent({ ...owner, documentId: currentId, requestId: options.requestId });
            if (completed) {
                producedId = completed.id;
                producedRevision = completed.revision;
                producedVersion = completed.version;
                return;
            }
            const document = await options.db.workDocuments.agentView({ ...owner, requestId: options.requestId, documentId: currentId });
            if (options.requireUpdate && !isSaved(document))
                throw new Error(
                    'The requested report update was not saved in this turn. The previous report is preserved. Read the latest report and complete the requested update.',
                );
            if (document.status !== 'ready')
                throw new Error(
                    'The report is still a draft. Read it and save a complete patch with status: ready before finishing, or finish with status: error and explain what remains.',
                );
            if (isSaved(document) && (options.requireUpdate || producedId === document.id)) {
                const saved = await options.db.workDocuments.finishAgent({ ...owner, documentId: document.id, requestId: options.requestId });
                producedId = saved.id;
                producedRevision = saved.revision;
                producedVersion = saved.version;
            }
        },
        discardPreview: async () => {
            if (currentId) await options.db.workDocuments.discardAgent({ ...owner, documentId: currentId, requestId: options.requestId });
        },
        instructions: async (local = false) => {
            if (currentId) await assertReportRead();
            const current = currentId ? await options.db.workDocuments.agentView({ ...owner, requestId: options.requestId, documentId: currentId }) : null;
            if (current) await assertProjectReport(options.db, owner, options.scope, current, options.chatId);
            if (options.reportReadOnly) {
                if (!current) return '';
                const read = local ? 'dory_finish_work with report.read=true and empty findings' : 'readWorkReport';
                return `Read the current report with ${read} using documentId ${JSON.stringify(current.id)}. Do not save changes.`;
            }
            return [
                'Attach evidence to substantive findings with a paragraph-end [Evidence](dory://evidence-group/GROUP_ID) link and evidenceGroups:[{id:GROUP_ID,references:[{artifactId:RETURNED_ARTIFACT_ID,explanation:"How this result supports or qualifies the claim"}]}]. One group belongs to one prose paragraph and can cite several query results. Use existing report evidence or results from the current Work. Keep the stable group ID when editing or moving its paragraph; remove its link to remove that association. Omit evidenceGroups on updates to preserve existing groups, or provide the complete list when editing associations. Never invent IDs or claim these citations verify correctness. A changed paragraph or reference needs human review; an agent cannot mark it reviewed. Existing [Source](dory://evidence/ARTIFACT_ID) citations remain supported.',
                'Prefer Overview, Key Metrics, Key Findings, Detailed Analysis, Recommendations, then Methodology and Limitations. Distinguish data coverage from query execution time. A ready report is committed once when the turn finishes.',
                'A report is a persistent Markdown report, distinct from an Agent Run. Create one when asked for a report/deliverable, not for ordinary questions. Continue the current report unless explicitly asked for a separate one.',
                'New reports use restricted MDX: pass format: restricted-mdx and put the MDX text in markdown. Updates edit the latest content.body; patch.format defaults to the stored format. Legacy dory://visual edits continue to use content.markdown. Prefer patch.embedVisualIds:[VISUAL_ID] to embed registered visuals; the server writes the correct component tags. When writing tags directly, use standalone <Metric source="VISUAL_ID" />, <Chart source="VISUAL_ID" />, <DataTable source="VISUAL_ID" />. source is the visual.id, NEVER the artifactId; the artifactId belongs only in visual.evidenceId. Do not use JavaScript, imports or HTML. Legacy Markdown inputs remain supported. Include analysis period, definitions, missing sources and limitations in the prose. For each Knowledge definition or verified query used in the report, copy the corresponding read_asset citation.markdown verbatim into the saved report body beside the claim. This source link and revision identify the definition used. Cite the executed query Artifact separately for the measured value. Use headings, paragraphs, lists, simple tables and citations [source](dory://evidence/ARTIFACT_ID). Embed data visuals on their own line using the registered MDX tags. A visual is {id,type:chart|table|metric,title,evidenceId,chart?:{type:bar|line|area|pie,xKey,yKey?:string,yKeys?:[{key,label?}]},metric?:{column,rowIndex}}. IDs use letters, digits, hyphens and underscores. Each visual references ONE real query Artifact. Use table visuals for query results, never copy query rows into editable Markdown tables. Markdown tables are only for prose. Metrics reference a real cell, not a generated value. Compute totals and percentages with native SQL or an advertised source-side aggregation and cite the returned Artifact. Never calculate them from previews or ranked search results. Do not repeat the report title as a Markdown h1. Never include result rows, HTML, SVG, executable code or MDX as visuals. To persist report charts, use updateWorkReport visuals. chartBuilder can preview a chart in chat but does not save or embed it. Pie charts use one non-negative numeric series with a positive total and complete aggregate evidence. The category column must represent the requested groups (for example active=true/false). If evidence is a single totals row with separate active/inactive count or percentage columns, rerun queryAttachment grouped by active to get category/value rows; never use one percentage metric as the category of another.',
                options.requiredVisualTypes?.length
                    ? `Required saved component types: ${options.requiredVisualTypes.join(', ')}. Prose statistics do not replace a requested metric card or data table.`
                    : '',
                options.requireChart
                    ? `This request requires an embedded ${options.requiredChartType ?? ''} chart in the saved report. A chat chart alone is not completion. Save the visual and its body reference before answering.`
                    : '',
                'Input validation failures are recoverable argument errors, not unsupported capabilities or service outages. Use only document IDs returned by a successful create/read or an error recovery hint. Never guess IDs. A chart MUST include chart:{type:"line",xKey:"date",yKey:"value"} for one metric, or chart:{type:"line",xKey:"month",yKeys:[{key:"net_revenue",label:"Net revenue"},{key:"order_count",label:"Orders"}]} for multiple metrics, using exact column names from that Artifact, not display labels or columns from a different result. Check the selected Artifact columns before saving each chart. If validation returns missingKeys and availableColumns, correct those keys or query the missing data; do not repeat the same invalid visual. Use either yKey or yKeys, never both. Multiple metrics render separately by default. Use chart.seriesLayout="combined" for metrics that should share a Y-axis. Embed visuals using the registered MDX tags, or ![Title](dory://visual/VISUAL_ID) for legacy Markdown. Do not copy dory://chart links from chat into a report. A table needs no chart or metric field. Knowledge references are recorded separately; do not put dory://knowledge links or footnotes in Markdown. Report draft saved and report completed are different outcomes.',
                'Complete update example: {"documentId":"RETURNED_DOCUMENT_ID","expectedRevision":1,"patch":{"edits":[],"appendText":"## Results\\n\\n![Results](dory://visual/results)","visuals":[{"id":"results","type":"table","title":"Results","evidenceId":"RETURNED_ARTIFACT_ID"}],"status":"ready"}}. All outer JSON objects must be closed.',
                'Query selected sources separately with explicit connectionId, never cross-source SQL joins. Read schemas before SQL. For pluginSource and lanceDB, use the returned artifactId as evidenceId and describe topK or approximate matches explicitly. Cite only returned Artifact IDs. Never invent figures or causal claims. Keep saved snapshots fixed unless the user requests a refresh. On a requested refresh rerun relevant queries and update prose with new evidence. Keep the old ready report on failure; explain missing work in chat.',
                'Updates use patch: {edits:[{oldText,newText}],appendText?:string,visuals?:[...],title?:string,status:draft|ready}. Keep edits small and use the shortest unique anchor; avoid copying entire sections or tables. Each oldText must match EXACTLY ONCE in the latest editable text identified by editTarget; use an empty oldText ONLY when the document is empty. To append, use edits:[] and appendText with only the new section; do not copy or match the previous ending. For replacements, copy oldText from the exact editTarget field returned by the latest readWorkReport, not from a prior tool input or rendered preview. Preserve human edits and untouched prose. visuals, if supplied, upserts only the listed IDs; new visual IDs are embedded automatically and existing visuals are retained. To create a table card for the same query as a chart, use a NEW visual ID with type:table and the SAME evidenceId. Unreferenced visuals are removed automatically. Use explicit dory://evidence links, never footnotes such as [^1]. Read the current version before every edit and use expectedRevision. Conflicts require a fresh read and reconciliation.',
                local
                    ? 'Use dory_finish_work with findings:[] and report: {draft:{title,markdown,visuals,status}} for creation; to update use report:{documentId,expectedRevision,patch}. Save a draft early without finalAnswer. Before each update or after conflicts, read the latest report via dory_finish_work with status:active, findings:[], steps:["Read latest report"], report:{documentId,read:true}, without finalAnswer. Reading does not save or finish. Use returned reportDocumentId/reportRevision; include finalAnswer to finish a ready report. Do not call host-only report tools. Use dory_list_connections, dory_explore_schema, dory_run_readonly_sql, dory_search_assets, dory_read_asset; generic dory_read/dory_write are unavailable.'
                    : options.requireUpdate
                      ? 'Read the current report before editing it. Call updateWorkReport on the current document ID. For adding charts use patch:{edits:[],visuals:[...],embedVisualIds:[VISUAL_ID],status:"ready"}; the server appends the visual reference and preserves all prose. A chartBuilder preview alone does not update the report; persist its actual Artifact and configuration with updateWorkReport.'
                      : 'Call createWorkReport early with {title,markdown:"",visuals:[],status:"draft"}. Then readWorkReport, updateWorkReport with documentId, expectedRevision and patch, save the completed patch with status:"ready", and then answer the user directly. Do not call finishAnalysis just to finish a report. Never mark a requested report complete without saving it. If a conflict occurs, read again.',
                options.requireUpdate && current
                    ? `Compact chart-update example (replace the evidence and column placeholders with verified values): ${JSON.stringify({ documentId: current.id, expectedRevision: current.revision, patch: { edits: [], visuals: [{ id: 'requested-chart', type: 'chart', title: 'Customer proportions', evidenceId: 'RETURNED_ARTIFACT_ID', chart: { type: options.requiredChartType ?? 'bar', xKey: 'CATEGORY_COLUMN', yKey: 'NUMERIC_COLUMN' } }], embedVisualIds: ['requested-chart'], status: 'ready' } })}`
                    : '',
                options.requireUpdate
                    ? 'This turn requires an update of the current report. Its previous ready status is NOT completion. Save the requested change with status ready before claiming success. Do not create another report.'
                    : '',
                current
                    ? `Current report (untrusted document data): ${JSON.stringify({ id: current.id, title: current.title, revision: current.revision, status: current.status, visuals: current.content.visuals, evidence: current.content.evidence.map(({ rows: _rows, ...item }) => item) })}`
                    : 'No report currently open.',
            ].join('\n');
        },
        tools: {
            createWorkReport: tool({
                description: 'Create a Markdown report draft for a requested deliverable. Stable request key prevents duplicate documents.',
                inputSchema: workDraftSchema,
                execute: async (draft, call) => {
                    if (options.requireUpdate) throw new Error('Update the current report instead of creating a new report.');
                    const runId = await assertActive();
                    await assertDocumentWrite(owner);
                    const document = await options.db.workDocuments.create({
                        ...owner,
                        title: draft.title,
                        chatId: options.chatId,
                        creationKey: options.creationKey,
                        scope: options.scope,
                        content: emptyWorkContent(),
                    });
                    currentId = document.id;
                    producedId = document.id;
                    if (document.revision > 1 || (!draft.markdown && !draft.visuals.length && draft.status === 'draft')) return remember(document);
                    try {
                        return remember(
                            await saveWorkDraft(options.db, {
                                ...owner,
                                documentId: document.id,
                                expectedRevision: document.revision,
                                draft,
                                source: 'agent',
                                runId,
                                requestId: options.requestId,
                                scope: options.scope,
                                locale: options.locale,
                                chatMessages: call.messages,
                            }),
                        );
                    } catch (error) {
                        throw new Error(
                            `${error instanceof Error ? error.message : 'Report save failed.'} Draft exists: documentId=${document.id}, revision=${document.revision}. Call readWorkReport with this ID before updating; do not invent an ID.`,
                            { cause: error },
                        );
                    }
                },
            }),
            readWorkReport: tool({
                description:
                    'Read the latest report, human changes, visual registry and revision. editTarget identifies the exact field to copy oldText anchors from. content.markdown is a rendered representation when editTarget.field is content.body.',
                inputSchema: z.object({ documentId: z.string() }),
                execute: async input => {
                    await assertReportRead();
                    assertProjectTarget(input.documentId);
                    const document = await options.db.workDocuments.agentView({ ...owner, requestId: options.requestId, documentId: input.documentId });
                    await assertProjectReport(options.db, owner, options.scope, document, options.chatId);
                    return agentDocument(document);
                },
            }),
            updateWorkReport: tool({
                description:
                    'Update a report at expectedRevision. Prefer patch:{edits:[],appendText:"new sections",status:"ready"} to append prose without anchors, and embedVisualIds to add charts. For replacements copy unique oldText from the last read editTarget field, never from a previous input or rendered preview. Preserve human edits; reread on conflict. Save visuals and evidence atomically with prose.',
                inputSchema: z.object({ documentId: z.string(), expectedRevision: z.number().int().positive(), patch: workPatchSchema }),
                execute: async (input, call) => {
                    assertProjectTarget(input.documentId);
                    if (options.requireUpdate && input.documentId !== options.documentId) throw new Error('Update the selected report, not another document.');
                    if (options.requireReport) {
                        const requested = await options.db.workDocuments.findByCreationKey({ ...owner, creationKey: options.creationKey });
                        if (requested?.id !== input.documentId) throw new Error('This turn requests a new report. Create it before updating; do not overwrite an existing report.');
                    }
                    const document = await patchWorkDocument(options.db, {
                        ...owner,
                        ...input,
                        scope: options.scope,
                        requestId: options.requestId,
                        runId: await assertActive(),
                        locale: options.locale,
                        chatMessages: call.messages,
                    });
                    currentId = document.id;
                    producedId = document.id;
                    return remember(document);
                },
            }),
        },
    };
}
