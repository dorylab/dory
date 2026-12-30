import type { ChartOptions, ChartType } from './chat-chart';
import type { ReportLayout } from './work-document';

/** Local-only intent. Neither the source identifiers nor filters are sent to the reader. */
export type ReportTableSelection = {
    id: string;
    search: string;
    sorting: Array<{ id: string; desc: boolean }>;
    hidden: string[];
};

export type ReportSnapshotSelection = {
    itemIds?: string[];
    batch?: string;
    /** Presentations display only the active dashboard tab. */
    presentationPageId?: string;
    filters?: Array<{ column: string; values: string[]; from?: string; through?: string }>;
    tables?: ReportTableSelection[];
    charts?: Array<{ id: string; hidden: string[] }>;
    /** Temporary query results cannot be reproduced from the saved version. */
    unavailableIds?: string[];
};

export type ReportSnapshotBlock = {
    page: number;
    width: number;
    rowStart?: boolean;
} & (
    | { kind: 'text'; style: 'paragraph' | 'heading' | 'code' | 'quote' | 'divider'; text: string }
    | { kind: 'metric'; title: string; items: Array<{ label: string; value: string; comparison?: string }> }
    | {
          kind: 'chart';
          title: string;
          chartType: ChartType;
          presentation: 'combined' | 'separate' | 'workspace';
          options?: ChartOptions;
          series: string[];
          points: Array<{ label: string; values: Array<number | null> }>;
      }
    | { kind: 'table'; title: string; columns: string[]; rows: string[][] }
);

/** The complete portable format. No WorkDocumentContent, WorkEvidence, query objects or markup. */
export type ReportShareSnapshotV1 = {
    schemaVersion: 1;
    title: string;
    version: number;
    layout: ReportLayout;
    locale: 'en' | 'zh' | 'ja' | 'es';
    blocks: ReportSnapshotBlock[];
};
