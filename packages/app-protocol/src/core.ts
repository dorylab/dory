// Only value shapes. This entry has no browser, transport or driver globals.
export type * from './connection.ts';
export type * from './ai.ts';
export type AppType = 'datasource' | 'connection';
export type ScanInput = { database?: string; table: string; columns?: string[]; offset?: number; limit?: number };
export type Column = { name: string; type: string; nullable?: boolean };
export type ScanPage = { rows: Record<string, unknown>[]; nextOffset: number; hasMore: boolean; partial?: boolean; total?: number };
export type RemoteSqlResult = { columns: Column[]; rows: unknown[][]; truncated: boolean; affectedRows?: number };
