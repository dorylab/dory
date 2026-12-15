// Keep this registry independent of database clients so the desktop installer can reserve built-in IDs.
const ids = [
    'clickhouse',
    'cloudflare-d1',
    'doris',
    'duckdb',
    'mariadb',
    'mysql',
    'neon',
    'oracle',
    'postgres',
    'sqlite',
    'snowflake',
    'starrocks',
    'supabase',
    'sqlserver',
] as const;
export type DriverType = (typeof ids)[number];
const builtins = new Set<string>(ids);
export function isConnectionDriverType(value: unknown): value is DriverType {
    return typeof value === 'string' && builtins.has(value);
}
