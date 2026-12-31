import type { ReportResultPointer } from './report-updates';
import type { MemorySuggestion } from './knowledge-memory';

/** Canonical, server-read execution evidence. No raw rows or user explanations belong here. */
export type SqlHandoffItem = {
    title: string;
    original: ReportResultPointer;
    sourceArtifactId: string;
    result: ReportResultPointer;
    executedAt: string;
    artifactId: string;
    columns: string[];
    snapshotSources?: { table: string; version: number }[];
};

export type SqlHandoffEvidence = {
    source: 'work' | 'report';
    workId: string;
    sourceMessageId?: string;
    report?: { documentId: string; revision: number; componentId?: string };
    items: SqlHandoffItem[];
};

export type SqlHandoffPreview = {
    handoffId: string;
    chatId: string;
    projectId: string | null;
    chatTitle: string;
    evidence: SqlHandoffEvidence;
};

/** A sent correction is independent of the editor, result retention and proposal status. */
export type SqlHandoffHistoryItem = {
    title: string;
    sourceArtifactId: string;
    artifactId: string;
    resultSetId: string;
    setIndex: number;
    originalSql: string;
    revisedSql: string;
    rowCount: number;
    resultAvailable: boolean;
};

export type SqlHandoffHistoryEntry =
    | { messageId: string; available: false }
    | { messageId: string; available: true; handoffId: string; source: SqlHandoffEvidence['source']; items: SqlHandoffHistoryItem[] };

export type SqlHandoffRun = {
    memorySuggestion?: MemorySuggestion | null;
    original: ReportResultPointer;
    sourceMessageId: string;
    results: { pointer: ReportResultPointer; limited: boolean; preview: Record<string, unknown>[] }[];
};
