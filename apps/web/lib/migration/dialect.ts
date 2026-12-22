export type Dialect = 'mysql' | 'postgres' | 'sqlite' | 'duckdb' | 'clickhouse' | 'snowflake' | 'sqlserver';

export function migrationDialect(type: string): Dialect | null {
    const value = (type || '').toLowerCase();
    if (value.includes('mysql') || value.includes('mariadb')) return 'mysql';
    if (value.includes('postgres') || value.includes('neon') || value.includes('supabase')) return 'postgres';
    if (value.includes('sqlite')) return 'sqlite';
    if (value.includes('duckdb')) return 'duckdb';
    if (value.includes('clickhouse')) return 'clickhouse';
    if (value.includes('snowflake')) return 'snowflake';
    if (value.includes('sqlserver') || value.includes('mssql')) return 'sqlserver';
    if (value === 'doris' || value === 'starrocks') return 'mysql';
    return null;
}
