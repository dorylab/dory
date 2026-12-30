import type { ChatAttachmentSource } from './chat-attachment';
import type { ChartOptions } from './chat-chart';

export type AnalysisScope = {
    connectionMode?: 'auto' | 'manual' | 'none';
    knowledgeMode?: 'auto' | 'manual' | 'none';
    connectionIds: string[];
    knowledgeModelId?: string | null;
    knowledgeModelIds?: string[];
    databasesByConnection?: Record<string, string | string[]>;
    /** Server-resolved provenance. Never accepted as client scope overrides. */
    knowledgeSourceIds?: string[];
    projectId?: string;
    projectRevision?: number;
    projectArtifactIds?: string[];
    projectReportIds?: string[];
    projectContextId?: string;
};
export type RunReportGeneration =
    | { status: 'running'; requestId: string; expiresAt: number }
    | { status: 'failed'; requestId: string; error: string }
    | { status: 'ready'; requestId: string; documentId: string };

export type RunReportStatus = { status: 'idle' | 'running' } | { status: 'failed'; error: string } | { status: 'ready'; documentId: string };

export type WorkEvidence = {
    /** Original saved evidence for a separate automation refresh batch. */
    sourceArtifactId?: string;
    pluginSource?: import('./plugin-result').PluginResultSource | null;
    appliedKnowledge?: import('./knowledge-citation').AppliedKnowledge[];
    snapshotId?: string;
    sourceDatabaseName?: string | null;
    sourceSchemaName?: string | null;
    columnTypes?: Array<{ name: string; type: string }>;
    dataRange?: { from?: string; through?: string };
    attachmentSource?: ChatAttachmentSource;
    artifactId: string;
    title: string;
    connectionId: string | null;
    connectionName: string | null;
    sql: string | null;
    capturedAt: string;
    columns: string[];
    rows: Record<string, unknown>[];
    rowCount: number | null;
    truncated: boolean;
    runId: string | null;
};
export type ScenarioInput = {
    id: string;
    label: string;
    control: 'number' | 'slider' | 'select';
    unit?: string;
    minimum: number;
    maximum: number;
    step: number;
    baseline: number;
    defaultValue: number;
    options?: number[];
};
export type ScenarioOutput = {
    id: string;
    label: string;
    formula: string;
    display: 'number' | 'percent' | 'bar';
    unit?: string;
};
export type ReportSimulation = { inputs: ScenarioInput[]; outputs: ScenarioOutput[] };
export type WorkVisual = {
    simulation?: ReportSimulation;
    chartSpec?: import('./workspace-chart').WorkspaceChartSpec;
    chartData?: { data: Record<string, unknown>[]; series: Array<{ key: string; label: string }>; bucketHint?: string | null };
    id: string;
    type: 'metric' | 'chart' | 'table';
    title: string;
    evidenceId: string;
    chart?: { type: 'bar' | 'line' | 'area' | 'pie'; xKey: string; options?: ChartOptions; seriesLayout?: 'combined' | 'separate' } & (
        | { yKey: string; yKeys?: never }
        | { yKey?: never; yKeys: Array<{ key: string; label?: string }> }
    );
    metric?: {
        column: string;
        rowIndex: number;
        format?: 'number' | 'percent' | 'currency';
        precision?: number;
        currency?: string;
        percentScale?: 'ratio' | 'whole';
        unit?: string;
        comparison?: { column: string; rowIndex: number };
        items?: Array<{ column: string; rowIndex: number; label: string }>;
    };
    allowSubset?: boolean;
};
export type ReportEmbed =
    | { type: 'metric'; artifactId: string; snapshotId: string; config: { title: string; metric: NonNullable<WorkVisual['metric']>; allowSubset?: boolean } }
    | {
          type: 'chart';
          artifactId: string;
          snapshotId: string;
          config: { title: string; chart?: NonNullable<WorkVisual['chart']>; chartSpec?: WorkVisual['chartSpec']; chartData?: WorkVisual['chartData']; allowSubset?: boolean };
      }
    | { type: 'table'; artifactId: string; snapshotId: string; config: { title: string; allowSubset?: boolean } };
export type ReportDiagnostic = { message: string; line?: number; column?: number };
export type ReportEvidenceGroup = {
    id: string;
    references: Array<{ artifactId: string; explanation?: string }>;
    /** Human review state, computed by the server when prose or references change. */
    needsReview?: boolean;
};
export type ReportLayout = 'document' | 'dashboard' | 'slides';
export type DashboardMetric = { mode: 'sum' | 'count' | 'ratio' | 'margin'; numerator: string; denominator?: string };
export type DashboardPage = { id: string; label: string; hidden?: boolean };
export type DashboardFilter = {
    id: string;
    label: string;
    column: string;
    kind: 'category' | 'date';
    pageId?: string;
    allowed?: string[];
    defaults?: string[];
    from?: string;
    through?: string;
    parentId?: string;
};
export type DashboardBinding = {
    grain?: string;
    filters?: Array<{ filterId: string; column: string }>;
    sourceVisualId?: string;
    metric?: DashboardMetric;
    drill?: { columns: string[]; detailVisualId?: string };
};
export type ReportPlacement = {
    pageId?: string;
    binding?: DashboardBinding;
    id: string;
    span?: 1 | 2 | 3 | 4;
    /** Width on the 12-column report grid. span remains the legacy four-column fallback. */
    columns?: number;
    rowStart?: boolean;
    hidden?: boolean;
    breakBefore?: boolean;
    scenario?: { revenue: string; cost: string; costType: 'cost' | 'profit' };
};
export type ReportLayouts = {
    version: 1;
    /** Reading and presenting use a single ordered dashboard placement list. */
    unified?: true;
    defaultLayout: ReportLayout;
    document?: ReportPlacement[];
    dashboard?: ReportPlacement[];
    dashboardPages?: DashboardPage[];
    dashboardFilters?: DashboardFilter[];
    textBlocks?: { id: string; anchor: string }[];
    slides?: ReportPlacement[];
};
export type WorkDocumentContent = {
    /** Only presentation overrides. The canonical body and its evidence are shared. */
    layouts?: ReportLayouts;
    workspaceOrigin?: { baseRevision: number; draftRevision: number };
    sourceWorkId?: string;
    format?: 'restricted-mdx';
    schemaVersion?: 1;
    body?: string;
    embeds?: Record<string, ReportEmbed>;
    diagnostics?: ReportDiagnostic[];
    agentWrite?: { requestId: string; revision: number; visualIds: string[]; writeKey?: string };
    markdown: string;
    visuals: WorkVisual[];
    evidence: WorkEvidence[];
    evidenceGroups?: ReportEvidenceGroup[];
    /** Editor-only acknowledgement; stripped before content is persisted. */
    reviewedEvidenceGroupIds?: string[];
    knowledge: Array<{ ref: string; title: string; revision: string; content: string; sourceVersion?: number }>;
};
export type WorkDocumentView = {
    id: string;
    title: string;
    chatId: string | null;
    scope: AnalysisScope;
    content: WorkDocumentContent;
    revision: number;
    /** Ordinal of this saved version in the report history. */
    version?: number;
    status: 'draft' | 'ready';
    archivedAt: string | null;
    createdAt: string;
    updatedAt: string;
};
export type WorkDocumentSummary = Omit<WorkDocumentView, 'content'> & { sourceMessageId?: string | null; summary?: string; sourceLabels?: string[] };
