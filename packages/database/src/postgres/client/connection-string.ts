export function normalizePostgresConnectionString(connectionString: string): string {
    const url = URL.parse(connectionString);
    if (!url || (url.protocol !== 'postgres:' && url.protocol !== 'postgresql:')) return connectionString;

    // pg uses the last value for repeated parameters. Preserve explicit libpq semantics.
    if (url.searchParams.getAll('uselibpqcompat').at(-1) === 'true') return connectionString;

    const sslMode = url.searchParams.getAll('sslmode').at(-1)?.toLowerCase();
    if (sslMode !== 'prefer' && sslMode !== 'require' && sslMode !== 'verify-ca') return connectionString;

    // Keep pg 8's certificate and hostname checks when these aliases change in pg 9.
    url.searchParams.set('sslmode', 'verify-full');
    return url.toString();
}
