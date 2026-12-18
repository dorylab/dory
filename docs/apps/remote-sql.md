# Remote SQL data sources

Databend Studio is a data source app for Dory host level 0.41.0. Install it from a compatible App Center catalog, then choose **New Connection**. Enter the SQL endpoint (https:// for TLS), SQL account and default database. For Databend Cloud, enter the tenant endpoint and warehouse shown by **Connect** in the Cloud console. Self-hosted Databend uses port 8000 by default. **Test** runs a read-only probe and checks that the HTTP API can return SQL NULL distinctly from the text `NULL` (`format_null_as_str=0`). Databend v1.2.881 was tested. A successful Cloud test may resume the warehouse.

## Driver and workspace

Declare `driver.fields` as `[{"key":"remote","kind":"remote","required":true}]` and set `minHostVersion` to `0.41.0`. The host supplies `config.remote` to the driver on test and open. It contains the endpoint origin, username, password, and optional database, warehouse and role. The app frame receives the connection context through the SDK. Editing an existing credential and changing the endpoint or SQL username requires entering the password again.

- `catalog.databases` enables `listDatabases`. Return an array of objects with a `database` field. `listTables`, `describeTable` and `scan` can address an object using separate database and table fields. `data.scan` pages can contain up to 200 rows.
- Declare `dory.explorer` and `dory.sql-console` as built-in views. The plugin can open either via `workspace.openView({ view, params: { database, table } })`. SQL executes when the user runs it in the console.
- `sql.execute` grants the driver a typed `executeSql` method. The host derives `readOnly` for each request. Basic projections, comparisons, common aggregates and simple catalog queries are available with SQL read access. Other statements need the plugin's `sql.write` capability, Dory write permission for that connection, and sufficient Databend privileges. The console displays up to 1,000 rows. A truncated result is labeled.
- Cancellation targets the active query. Following a connection loss during a write, check its outcome in Databend before sending it again.

## Development and release

The matching App Kit provides an offline sample catalog for remote data source browser previews. To use a test database, run `dory-app preview --remote-config /path/to/private-profile.json`. The file has the same fields as `config.remote`. Keep it outside the plugin project. The installed app uses the host connection form. Desktop protects credentials with Electron safe storage. Self-hosted Web protects credentials using the configured data-source encryption key and organization scope.

Remote capabilities require a new catalog channel because earlier hosts validate the entire index before checking each app's minimum host version. Host level 0.41.0 defaults to the public `catalog-v3.json` URL. Until this listing is published, a missing public index falls back to the signed v2 listing. Deployments using a custom catalog can set `DORY_APP_CATALOG_URL` explicitly. Pair it with `catalog-media-v3.json`. Include the existing catalog and media files and signatures when promoting a GitHub release to latest so previous hosts can still install their compatible apps.
