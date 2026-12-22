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
export type QueryPlanInput = { sql: string; database?: string; tables: QueryPlanTable[]; signal: AbortSignal };

export const MYSQL_EXPLAIN_COLUMNS = ['id', 'select_type', 'table', 'partitions', 'type', 'possible_keys', 'key', 'key_len', 'ref', 'rows', 'filtered', 'Extra'] as const;
export const MYSQL_EXPLAIN_TABLE_MAX_ROWS = 300;
export const MYSQL_EXPLAIN_TABLE_MAX_BYTES = 256 * 1024;
export type MySqlExplainTableResult = { rows: (string | number | null)[][]; truncated: boolean };

export type QueryPlanAPI = {
    explain: (input: QueryPlanInput) => Promise<QueryPlanResult>;
    explainTable: (input: QueryPlanInput) => Promise<MySqlExplainTableResult>;
};

export class QueryPlanError extends Error {
    constructor(readonly reason: 'UnsupportedServer' | 'UnsupportedTable' | 'UnsupportedMode' | 'InvalidPlan' | 'Timeout') {
        super(reason);
    }
}
