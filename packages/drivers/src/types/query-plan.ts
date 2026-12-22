export const QUERY_PLAN_KINDS = ['query', 'table', 'join', 'sort', 'group', 'distinct', 'union', 'subquery', 'other'] as const;

export type QueryPlanNode = {
    id: string;
    parentId: string | null;
    kind: (typeof QUERY_PLAN_KINDS)[number];
    operation: string;
    table?: string;
    access?: string;
    index?: string;
    possibleIndexes?: string[];
    rowsExamined?: number;
    rowsProduced?: number;
    filtered?: number;
    cost?: number;
    temporary?: boolean;
    filesort?: boolean;
};

export type QueryPlanResult = { nodes: QueryPlanNode[]; rawJson: string; truncated: boolean };
export type QueryPlanTable = { database?: string; table: string };

export type QueryPlanAPI = {
    explain: (input: { sql: string; database?: string; tables: QueryPlanTable[]; signal: AbortSignal }) => Promise<QueryPlanResult>;
};

export class QueryPlanError extends Error {
    constructor(readonly reason: 'UnsupportedServer' | 'UnsupportedTable' | 'UnsupportedMode' | 'InvalidPlan' | 'Timeout') {
        super(reason);
    }
}
