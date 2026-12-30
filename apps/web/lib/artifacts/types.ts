import type { WorkspaceChartSpec } from '@dory/shared/types/workspace-chart';
import type { NamingMetadata } from '@dory/shared/utils/sql-name';

export type ArtifactType = 'result_set' | 'chart' | 'file';
export type ArtifactStatus = 'ready' | 'unavailable';

export type ArtifactChartState = Omit<WorkspaceChartSpec, 'version' | 'filters' | 'search'>;

export type ArtifactWorkspaceTarget =
    | {
          mode: 'agent';
          workId: string;
          connectionId: string;
          tabId: string;
          sessionId: string;
          setIndex: number;
          sql: string | null;
      }
    | {
          mode: 'sql';
          workId: null;
          connectionId: string;
          tabId: string;
          sessionId: string;
          setIndex: number;
          sql: string | null;
      };

type ArtifactSummaryBase = NamingMetadata & {
    id: string;
    title: string;
    status: ArtifactStatus;
    resourceId: string;
    parentArtifactId: string | null;
    sourceResultSetId: string | null;
    connectionId: string | null;
    connectionName: string | null;
    workId: string | null;
    agentRunId: string | null;
    runTitle: string | null;
    comparisonId: string | null;
    comparisonName: string | null;
    sourceType: string | null;
    createdByActorType: string;
    createdByActorId: string | null;
    createdByName: string | null;
    rowCount: number | null;
    byteSize: number | null;
    fileName: string | null;
    fileFormat: 'csv' | 'parquet' | null;
    createdAt: string;
    updatedAt: string;
    expiresAt: string | null;
    pinnedAt: string | null;
    pinnedByActorId: string | null;
    retentionDays: number | null;
    usedByCount: number;
};

export type ArtifactSummary = ArtifactSummaryBase & {
    type: ArtifactType;
};

type ResultSetContext = {
    resultSet: {
        id: string;
        columns: unknown[];
        dataAvailability: string;
        status?: string;
        limited?: boolean;
        pluginSource?: import('@dory/shared/types/plugin-result').PluginResultSource | null;
        sql: string | null;
        previewRowCount: number;
    } | null;
};

export type ResultSetArtifactDetail = ArtifactSummaryBase &
    ResultSetContext & {
        type: 'result_set';
        chartState: null;
        workspaceTarget: ArtifactWorkspaceTarget | null;
        downloadUrl: null;
        usedBy: Array<{ findingId: string; workId: string; title: string }>;
    };

export type ChartArtifactDetail = ArtifactSummaryBase &
    ResultSetContext & {
        type: 'chart';
        chartState: ArtifactChartState | null;
        workspaceTarget: ArtifactWorkspaceTarget | null;
        downloadUrl: null;
        usedBy: Array<{ findingId: string; workId: string; title: string }>;
    };

export type FileArtifactDetail = ArtifactSummaryBase &
    ResultSetContext & {
        type: 'file';
        chartState: null;
        workspaceTarget: null;
        downloadUrl: string | null;
        usedBy: Array<{ findingId: string; workId: string; title: string }>;
    };

export type ArtifactDetail = ResultSetArtifactDetail | ChartArtifactDetail | FileArtifactDetail;
