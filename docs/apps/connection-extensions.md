# Connection extensions and Log Viewer

[Log Viewer](https://github.com/dorylab/dory-apps/releases/latest) is a [Dory App API](api.md) connection app for searching logs in existing SQL tables. It adds a React page and an isolated backend while preserving the connection's driver, default page and existing tools.

To upgrade from version 0.3.0, choose **Update** under **App Center → Installed**. The app ID `dory.discover` and workspace page ID `discover` stay the same. Existing links, shared log views and personal settings carry over.

## Install and use Log Viewer

1. Open **App Center**, select **Log Viewer**, check the publisher and requested access, then install. On a self-hosted instance, platform admins and Docker organization owners and admins install once for all organizations. Desktop keeps installations in the local profile. The existing [runtime switches and catalog trust configuration](README.md) apply. Headless is excluded.
2. Open ClickHouse, DuckDB, Apache Doris or StarRocks. **Log Viewer** appears alongside the original connection tools. In a former MySQL connection, use **Edit connection** to select the actual compatible engine and confirm the existing port. New Doris and StarRocks connections default to 9030. A MySQL connection never opts in automatically.
3. A connection editor chooses **Create log view**, the database, schema when available, table, timestamp and message. Review the sample rows and suggested mappings. For integer times, select the Unix unit explicitly. Configure a non-null unique ID for reliable pagination, a Trace ID for correlation and attributes for JSON paths.
4. Choose a log view and search the message text. Click a severity in the histogram to filter by that level. Click it again to remove the filter. Drag across the bars to narrow the time range and choose **Undo zoom** to return to the previous range.
5. Select a field to see its most frequent values, then include or exclude a value. Add fields as columns and switch between **Logs** and **Table** without losing your selection. The histogram counts all matching events. The results header also shows how many rows have loaded.
6. Open a record to search its fields and values, inspect the JSON or move between loaded events. Choose **Surrounding logs** for context or **Same trace** when the event has a mapped trace ID. **Open in SQL Console** creates an unexecuted draft for users with SQL access.
7. Search state and layout are private to each member and view. Multiple named views can use the same table. Removing a view deletes its configuration and personal states. Disabling, upgrading and reinstalling retain these records. No operation mutates the source table.

For named views shared across devices, members must use the same self-hosted Dory database. Desktop stores the configuration in the local workspace. No data is synchronized to a cloud service by the extension.

## Configuration and access

The [example manifest](../../tests/fixtures/apps/extension/dory.manifest.json) uses `type: "connection"` and `apiVersion: 1`. Log Viewer targets `clickhouse`, `doris`, `duckdb` and `starrocks`. Include the same target and permissions in the signed catalog so users can review them before installation. The host serves the Vite build in an isolated frame. The [backend](guide/en/backend.queries.md) reads configured views through the host for search, histograms, field statistics, surrounding logs, same-trace events and the latest event. The page continues to manage views, personal state and SQL Console handoff.

Log Viewer requests `schema.read`, `data.read` and `data.aggregate` for exploration. Creating, editing and deleting shared views also require `views.manage` and connection edit rights. The SQL Console action requires `workspace.openSqlConsole` and SQL read access. The UI uses the capabilities granted to the current session. The server checks every operation independently.

The route is `/{organization}/{connectionId}/apps/{appId}/{viewId}`. The signed page ID in the route and the UUID of a user-created log view serve different purposes. See the [SDK examples](api.md) for storing private state for each.

The server checks organization, authenticated login, source access, installation, version and connection configuration. A reader can describe tables already bound to a shared view. Editors can browse metadata, preview a selected table and modify bindings. A query supplies a view UUID, never a table or SQL text. Dory resolves the saved source and authorizes each operation, including SQL handoff. See [query semantics and real-engine tests](connection-app-queries.md) for timestamp precision, JSON and VARIANT compatibility, cursor limits and cancellation.

## Acceptance

Use a disposable workspace and a local test key. Never publish a catalog signed with this key. Follow the [Desktop test build steps](README.md#run-acceptance) to build Dory with the matching public key. Set `DORY` to the absolute host checkout path and run the following in a separate checkout of the Log Viewer source repository (`dorylab/discover`).

```sh
npm ci --ignore-scripts
npm run typecheck
npm test
npm run package -- --target all --output dist/rc-v2
```

From the Dory root with `DISCOVER` and `STUDIO` set to their respective checkouts and `DORY_WEB_TEST_IMAGE` set to a Linux image built from this tree, run the matching commands.

```sh
yarn workspace @getdory/app-protocol test
yarn workspace @getdory/app-sdk test
yarn workspace @dory/app-host test
(cd apps/web && yarn tsx --test scripts/tests/connection-app.test.ts)
node --import tsx scripts/acceptance/discover-desktop.mjs "$DISCOVER" apps/electron/dist/mac-arm64/Dory.app rc-v2 "$STUDIO"
node --import tsx scripts/acceptance/app-web-smoke.mjs "$STUDIO" "$STUDIO/fixtures/data" "$DISCOVER" rc-v2
```

The database test defaults to an in-memory PGlite instance. To exercise PostgreSQL instead, set `DORY_TEST_EXTENSION_DATABASE` to a fresh disposable database. The test runs migrations and inserts fixture rows.

For manual runs of the App platform contracts workflow, set `DORY_DISCOVER_TEST_REVISION` and `DORY_STUDIO_TEST_REVISION` to reviewed 40-character commits from the two independent repositories. Both checkouts must be accessible to the runner. The Linux and signed Desktop jobs exercise both apps against the same host builds.

### Verify signed backend packages in a disposable Linux host

For a narrower check before building a production Web image, prepare a local Node 24 Linux image, Playwright Chromium, OpenSSL, the Dory workspace dependencies, and release candidates from both app repositories. Set `NODE_IMAGE` to an existing image for the architecture under test, and `STUDIO_ARTIFACT` to the matching Linux directory containing `catalog-entry.json` and its archive. The Log Viewer directory `dist/rc-v2` should contain `catalog-entry.json` and its Linux archives. Use only generated sample databases. Point `SECOND_FIXTURE` at a separate copy created by the Studio fixture builder with offset 1,000. Studio's platform packages belong under `dist/rc-v2/<platform>-<arch>/`.

```sh
yarn workspace @dory/app-host build
node --import tsx scripts/acceptance/backend-host-linux.mjs \
    "$NODE_IMAGE" "$DISCOVER/dist/rc-v2" "$STUDIO_ARTIFACT" "$STUDIO/fixtures/data" "$SECOND_FIXTURE"
```

The runner creates a temporary HTTPS catalog with an ephemeral Ed25519 key. It installs the actual packages inside an offline container, checks each staged page's SDK handshake in a sandboxed Chromium frame, and calls the packaged backend worker through the private App Host socket. Log Viewer runs against 10,000 local DuckDB events through the Dory query compiler. Studio uses its bundled native driver against two read-only sample copies. Repeat for arm64 and x64. Run the full Web smoke test above for authentication, App Center and organization administration.

## Retire pre-release App data

Run this maintenance command from the Dory checkout before installing schema 2 packages. Close Desktop, the Web App Host, the local runtime and paired development CLIs to end their sessions. Use canonical absolute directories, take a backup and choose the environment explicitly. Start with a preview on a disposable workspace.

```sh
node --import tsx scripts/reset-apps.mjs --environment test --offline \
    --root "$APPS_DIRECTORY" --pglite "$PGLITE_DB_PATH"
```

For PostgreSQL, set `DORY_RESET_POSTGRES_URL` privately and replace the PGlite argument and its value with `--postgres`. Omitting the database selects filesystem cleanup alone. Repeat `--project /absolute/path` to include a retired project's cache. Use `--environment real` only for an explicitly approved live workspace. The preview returns counts and a scope-specific confirmation hash. Review them, then repeat the same offline command with `--apply "$CONFIRMATION"` to execute. Rerun the preview after cleanup or interruption. A changed plan requires fresh confirmation.

The tool disables retired installations before removing managed files and private configuration for `dory.discover` and `dory.lancedb-studio`. It rejects installed schema 2 versions. Raw databases, built-in connections, SQL tabs and audit records stay in place. A new installation needs fresh connections and log views.
