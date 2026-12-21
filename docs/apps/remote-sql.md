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
