export const grantActions = ['download', 'ask', 'subscribe', 'edit', 'delegate', 'external', 'embed'] as const;
export type GrantAction = (typeof grantActions)[number];
export type GrantRole = 'viewer' | 'editor' | 'manager';
export const roleActions: Record<GrantRole, GrantAction[]> = {
    viewer: ['ask'],
    editor: ['ask', 'edit'],
    manager: [...grantActions],
};
export type ResultScope = { column: string; values: string[] };
export type ReportGrantConfig = {
    role?: GrantRole;
    actions?: GrantAction[];
    follow?: boolean;
    itemIds?: string[];
    locale?: 'en' | 'zh' | 'ja' | 'es';
    scope?: ResultScope;
    allowFilter?: boolean;
    simulationId?: string;
    scenario?: number[];
    viewers?: Array<{ subject: string; values: string[] }>;
    portalPublicKey?: string;
    parentId?: string;
    delegatedBy?: string;
};
export type SharedWorkEntry = { role: 'user' | 'assistant' | 'result'; text: string };
export type SharedDisplay = { title?: string; precision?: number | null; chartType?: 'bar' | 'line' | 'area' };
export type SharedLayout = Array<SharedDisplay & { id: string; span: 1 | 2 | 3 | 4 }>;
export type SharedEditingState = { revision: number; placements: SharedLayout };
export type SharedSelection = { narrow?: string; values?: number[] };
export type SharedQuestion = { question: string; answer: string; selection?: SharedSelection };

/** Private Work conversations live with the revocable grant, never in the general tool-enabled chat history. */
export type ReaderWork = {
    id: string;
    revision: number;
    updatedAt: string;
    draft: string;
    selection?: SharedSelection;
    questions: SharedQuestion[];
};
export type ReaderWorkSummary = Pick<ReaderWork, 'id' | 'updatedAt'> & { shareId: string; title: string; kind: 'report' | 'work'; version?: number; firstQuestion?: string };
// Existing records contain only the original private Q&A list.
export type ReaderHistory = SharedQuestion[] | { questions: SharedQuestion[]; works: ReaderWork[] };
