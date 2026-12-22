export type TableComparisonValue = string | null;
export type TableComparisonKeyKind = 'integer' | 'binary-text';
export type TableComparisonColumn = {
    name: string;
    dataType: string;
    valueKind: 'integer' | 'decimal' | 'temporal' | 'text' | 'binary' | null;
    keyKind: TableComparisonKeyKind | null;
};

export type TableComparisonSnapshot = {
    columns: TableComparisonColumn[];
    primaryKey: string[];
    readPage: (columns: string[], after: string[] | undefined, limit: number) => Promise<TableComparisonValue[][]>;
    close: () => void;
};

export type TableComparisonAPI = {
    openSnapshot: (table: { database: string; table: string }, signal: AbortSignal) => Promise<TableComparisonSnapshot>;
};

export type TableComparisonErrorCode = 'UnsupportedServer' | 'UnsupportedTable' | 'UnsupportedKey' | 'UnsupportedValue';

export class TableComparisonError extends Error {
    constructor(readonly code: TableComparisonErrorCode) {
        super(code);
    }
}
