# Remote SQL data sources

Databend Studio 0.3.3 requires Dory 0.42.1 or later. Install it from a compatible App Center catalog, then choose **New Connection**. Enter the SQL endpoint (https:// for TLS), SQL account and default database. For Databend Cloud, enter the tenant endpoint and warehouse shown by **Connect** in the Cloud console. Self-hosted Databend uses port 8000 by default. **Test** runs a read-only probe and checks that the HTTP API can return SQL NULL distinctly from the text `NULL` (`format_null_as_str=0`). Databend v1.2.881 was tested. A successful Cloud test may resume the warehouse.

## Driver and workspace

Use App API v2 with typed fields in `driver.fields`. Set `minHostVersion` to `0.42.1` when using protected SQL methods. The host supplies `config.remote` to the driver on test and open. It contains the endpoint origin, username, password, and optional database, warehouse and role. The app frame receives the connection context through the SDK. Editing an existing credential and changing the endpoint or SQL username requires entering the password again.

- `catalog.databases` enables `listDatabases`. Return an array of objects with a `database` field. `listTables`, `describeTable` and `scan` can address an object using separate database and table fields. `data.scan` pages can contain up to 200 rows.
- Declare `dory.explorer` and `dory.sql-console` as built-in views. The plugin can open either via `workspace.openView({ view, params: { database, table } })`. SQL executes when the user runs it in the console.
- `sql.execute` grants the driver a typed `executeSql` method. The host derives `readOnly` for each request. Basic projections, comparisons, common aggregates and simple catalog queries are available with SQL read access. Other statements need the plugin's `sql.write` capability, Dory write permission for that connection, and sufficient Databend privileges. The console displays up to 1,000 rows. A truncated result is labeled.
- The host checks the active session's SQL grants before exposing and invoking custom methods. Methods starting with `sqlRead_` require SQL read access. Methods starting with `sqlWrite_` also require SQL write access. Custom views call fixed driver operations. Only the native console accepts arbitrary SQL.
- Overview opens first. Stage lets users browse and upload files, preview data, configure columns and review the import. Time Travel compares two snapshots using unique, non-null fields. Restoring creates a new table and leaves the source unchanged.
- Cancellation targets the active query. Following a connection loss during a write, check its outcome in Databend before sending it again.

## Development and release

The matching App Kit provides an offline sample catalog for remote data source browser previews. To use a test database, run `dory-app preview --remote-config /path/to/private-profile.json`. The file has the same fields as `config.remote`. Keep it outside the plugin project. The installed app uses the host connection form. Desktop protects credentials with Electron safe storage. Self-hosted Web protects credentials using the configured data-source encryption key and organization scope.

Official builds use the signed v4 App Center catalog and its matching media document. Keep earlier signed channels available for older hosts. Custom deployments can configure `DORY_APP_CATALOG_URL` and the corresponding public key.

## Read-only analytics for independent drivers

Host capability level 0.46.0 adds an optional `driver.analyticDialect` for remote API v2 apps. Choose `mysql`, `postgres`, `sqlite`, `trino` or `presto` and set `minHostVersion` to at least `0.46.0`. Declare `sql.execute` without `sql.write`. Older manifests retain their original SQL grammar. This level refers to the host API, not the App Kit package version.

The native console and Work use the same whole-statement check. The subset includes named nonrecursive CTEs, joins with comparisons, basic aggregates and ranking windows. For example, on a connection granted access to both catalogs:

```sql
WITH sales AS (
    SELECT c.region, o.customer, SUM(o.amount) AS total
    FROM lake.shop.orders o JOIN crm.main.customers c ON c.id = o.customer
    GROUP BY c.region, o.customer
)
SELECT region, customer, total, RANK() OVER (PARTITION BY region ORDER BY total DESC) AS position
FROM sales
```

The engine must also support the statement. Batches, comments, locking reads, modifying CTEs, unknown calls and unsupported syntax are rejected. Keep database permissions read-only. Drivers can reuse `analyticRead(sql, dialect)` from the matching protocol package for a second check. Structured Work methods must continue to validate their own arguments and construct bounded reads.

For sources such as Redis, return `partial: true` on a bounded or sampled scan even on the last page. This prevents Work from treating an exhausted preview as a complete data set. Use an explicit bounded read for complete results over a specified key set.

### First-party plugin projects

These projects have separate builds and version histories. A source repository does not imply availability in the signed catalog.

| Protocol | Projects |
| --- | --- |
| Remote libSQL | [Turso](https://github.com/dorylab/turso-studio), [libSQL](https://github.com/dorylab/libsql-studio) |
| MySQL | [TiDB](https://github.com/dorylab/tidb-studio), [OceanBase](https://github.com/dorylab/oceanbase-studio) |
| PostgreSQL | [CockroachDB](https://github.com/dorylab/cockroachdb-studio), [PGlite Socket](https://github.com/dorylab/pglite-studio) |
| Distributed SQL | [Trino](https://github.com/dorylab/trino-studio), [Presto](https://github.com/dorylab/presto-studio) |
| Key-value | [Redis](https://github.com/dorylab/redis-studio) |
