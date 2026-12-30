# Upgrading self-hosted DuckDB and Open Files

Web and Docker support both browser uploads and approved server files. Desktop keeps its system file picker, local reads and existing MotherDuck behavior. Run the normal application migrations for PostgreSQL or PGlite before starting the updated app. Migration `0083_uploaded_sources` adds upload ownership, table schemas, revision tracking and history visibility. It leaves existing Local Files datasets unchanged.

## Before upgrading

1. Stop writes and back up the application database, DuckDB databases, managed workspaces and original source files together. Keep the original files until you have checked your saved queries.
2. Identify the organization ID for each connection. Check the absolute paths **inside the Dory server or container**. The storage root defaults to `./localdata/local-files` relative to the server working directory. The supplied Compose file explicitly sets `DORY_LOCAL_FILES_STORAGE_DIR=/app/localdata/local-files` and mounts the `dory-localdata` volume at `/app/localdata`. Change the Compose service environment and mounts together if you need another root. Editing only the env file will leave the Compose value in effect.
3. Allocate space for a temporary private copy of each source being imported and for the resulting cached tables. Keep the workspace directory writable by Dory. Mount source directories read-only and keep secrets and unrelated data outside the storage root.

| Contents | Path below the storage root | Upgrade action |
| --- | --- | --- |
| Standalone DuckDB database | `<organizationId>/databases/<name>.duckdb` or `.db` | Move or mount the closed database here and update its saved connection path. Test and reconnect require an existing file. |
| Open Files source | `<organizationId>/files/<file>` | Mount only the approved files for this organization. Use the edit flow below if the saved path changed. |
| Managed workspace | `<organizationId>/datasets/<connectionId>/workspace.duckdb` | Preserve the existing tree and server path. Restore missing workspaces from backup. |
| Browser upload | `<organizationId>/datasets/<connectionId>/versions/<revision>/workspace.duckdb` | Back up this directory together with the application database. Allow space for both the current and incoming versions during an update. |

Use regular files and absolute paths without symlinks, hard links, wildcards or traversal. For example, a Compose deployment can add this entry alongside its existing volume for organization `org_123`:

```yaml
- /srv/dory/org_123/sources:/app/localdata/local-files/org_123/files:ro
```

The source path entered in Open Files would then be `/app/localdata/local-files/org_123/files/orders.csv`.

## Open a file

Choose **Data Sources → Add data source**, then select **CSV**, **Parquet**, **Excel**, **JSON** (including JSON Lines, `.jsonl` and `.ndjson`) or **TSV**. Each format uses DuckDB. On Desktop, choose one or more local files. On Web, choose **Upload file** or, if authorized, **Server file**. For a single file, select the sheets and SQL names, then choose **Open with DuckDB**. The SQL console opens the first selected table. If the connection fails after saving, retry from the new card.

### Open several files together

From any file card, select several files on Desktop or drop them into the browser upload area. You can mix CSV, TSV, Parquet, Excel, JSON and JSON Lines. By default the files share one DuckDB source. Choose a source name and review the SQL names before opening. Duplicate filenames receive numeric suffixes. Each file becomes a table. Workbooks with several sheets create one table per sheet, prefixed with the workbook’s SQL name. A group can contain up to 256 tables.

Desktop keeps the local file bindings. Web publishes one read-only snapshot after all files import successfully. The first table opens automatically. A grouped source cannot be replaced with a single file. To change the group, create a new source and verify it before removing the original.

Select **Create a separate data source for each file** to keep files independent. Successful imports are kept if another file fails. Retry only the failed files. Open a workbook individually to select specific sheets. Server path entry and version updates accept one file at a time.

Single-file and independent Desktop imports reuse matching single-file sources by default. If several connections match, open the file individually to choose one. Check **Create a separate data source** before choosing the path to keep an independent copy. Reopening never refreshes a cached source. Browser uploads create a new source even when the filename matches.

## Browser uploads and updates

Registered members, administrators and owners can upload CSV, TSV, Excel (XLSX or XLSM), JSON, JSON Lines and Parquet files. Shared Demo accounts and anonymous guests cannot upload files or replace versions. Dory saves the selected tables in DuckDB. For Excel uploads, clear **Use the first row as column names** if the first row contains data. Dory reuses this choice when updating the workbook. Keep your own copy of the original file for future updates. A browser upload cannot refresh from a server path.

- The uploader can query the data and choose **Upload new version** on the original card. Other members see it according to the organization's source permissions. Leaving and rejoining does not restore the uploader grant.
- Uploaded databases are read-only for SQL. Owners and administrators can choose **Upload new version → Make read-only** to block replacements too, including pending uploads. **Allow updates** removes this lock. A role restricted to reading this source still cannot replace it.
- Review the added columns before applying an update. New sheets are opt-in. A missing sheet, missing or renamed column, changed type or stale version stops the entire update. Correct the file and try again or create a separate data source. A successful replacement keeps the connection ID and SQL names and changes the data for everyone with access.
- If any previously populated table would become empty, Dory rejects the whole update and keeps the current version. Older versions without a recorded row flag receive the same protection. To publish an intentionally empty table, create a separate data source.
- The server stages originals under `DORY_IMPORT_TEMP_DIR/local-file-uploads` (by default under the system temporary directory in `dory-import`). Keep this directory private and outside the approved file mounts. Workers handling the same upload need access to the same temporary directory and persistent storage. Set `DORY_IMPORT_MAX_FILE_BYTES` and `DORY_IMPORT_MAX_MATERIALIZED_BYTES` to limit the upload and final DuckDB file respectively. Both default to 2 GiB when unset.
- Completion, cancellation and processing errors trigger temporary file cleanup. Unclaimed previews expire after 15 minutes. At startup and every 15 minutes, Web and Docker remove expired previews, incomplete uploads older than 30 minutes and processing directories older than 24 hours. Deleting an organization also clears its pending previews and managed upload versions. Server source files stay in place. If cleanup fails, the next sweep retries removal of the deleted organization's uploads.
- A crash during publication can leave an unused DuckDB revision. Check the active revision in the application database before reclaiming space.

## Refresh or rebind an existing dataset

Opening an Open Files connection leaves its saved views and data untouched. If Dory detects legacy virtual views, it shows a reminder. Queries against those views can report a file permission error until you explicitly refresh or rebind the dataset. Existing cached tables remain readable.

**Back up any custom SQL in managed views first.** Refreshing or saving rebuilds those views from the file and replaces custom definitions. Keep a copy of your edits under a different name if you need them.

When you rebind a file on Web or Docker, Dory allocates new internal cache names. An unrelated table such as `_orders_cache` can coexist with the managed `orders` view. If a new view name conflicts with another object, choose a different name and retry.

1. In **Connections**, open the dataset menu and select **Edit Connection**.
2. If the saved path still points to an approved file, select **Refresh saved file**. This imports the saved selection into cached tables. It requires import permission and write access to this connection. If a mount is missing, restore it and explicitly refresh again.
3. If the path changed or is outside the approved directory, enter the new server path and select **Preview**. Check the sheet selection and SQL names before choosing **Save Changes**. The old file does not have to be readable. A single-file relation keeps its SQL name and Excel sheets match by sheet name. Select and name renamed sheets explicitly. Unselected relations are removed when you save.
4. Check an existing query before restarting scheduled jobs. Connection and dataset IDs and the schema name stay the same. **Refresh again after changing a source file.** Removing a source file does not remove previously cached data.

Only users with unrestricted source scope, import permission, workspace write permission and the appropriate connection management permission can select a new server file. Ask an administrator to rebind the file if your role only permits refreshing the saved source.

If a refresh fails while saving metadata, restore the mount if needed and retry the same refresh before changing the source. DuckDB and the application database commit separately. Check both the saved file path and the query results before continuing.

For custom SQL views outside Open Files that read server files, import the files through Open Files and update your queries to use cached data. Keep external access disabled for Web SQL.

## Connection checks

- Check saved `access_mode` settings in both connection options and `instanceOptions`. Keys and values are case-insensitive. Resolve conflicts before reconnecting. Dory rejects an unverified read-only database. Verify the active catalog with `SELECT readonly FROM duckdb_databases() WHERE database_name = current_database()`.
- Web MotherDuck accepts an empty database, a simple name such as `analytics`, or `md:analytics?attach_mode=single`. Use letters, digits, underscores and hyphens, starting with a letter or underscore. Keep the token in the credential field. The server enforces SaaS mode and rejects unknown or conflicting URI parameters. Single mode requires a name. Use a token with the required remote privileges only. [MotherDuck attach modes](https://motherduck.com/docs/key-tasks/authenticating-and-connecting-to-motherduck/attach-modes/) describes which databases open initially.
- For connection failures, check the token, network and extension availability. If [SaaS mode](https://motherduck.com/docs/key-tasks/authenticating-and-connecting-to-motherduck/authenticating-to-motherduck/) cannot be verified, the connection stays closed. Check the driver and extension versions in staging. An unrecognized permission message also fails verification.
- Review the Web limits for large workloads. Defaults per instance are 512 MB memory, 2 threads and 1024 MB temporary storage. Configure `DORY_DUCKDB_MEMORY_MB`, `DORY_DUCKDB_THREADS`, `DORY_DUCKDB_TEMP_MB` and the query deadline `QUERY_REQUEST_TIMEOUT_MS` (default 120000 ms) as needed.

## Staging check for maintainers

From `apps/web`, run `node --import tsx --test scripts/tests/duckdb-{security,local-files,uploads}.test.ts`. Inject `DORY_TEST_MOTHERDUCK_TOKEN` through the test environment to enable the live test. Set `DORY_TEST_MOTHERDUCK_TABLE` to a readable `database.schema.table` with simple identifiers to exercise an actual remote table. Without the token the live test is skipped.
