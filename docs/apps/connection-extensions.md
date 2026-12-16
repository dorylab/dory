# Connection extensions and Discover

Discover is a [Dory App API](api.md) connection app. It adds a React page and an isolated backend to existing SQL connections. The host preserves the connection's driver, default page and existing tools.

## Install and use Discover

1. Open **App Center**, select **Discover**, check the publisher and requested access, then install. On a self-hosted instance, a platform administrator installs once for all organizations. Desktop keeps installations in the local profile. The existing [runtime switches and catalog trust configuration](README.md) apply. Headless is excluded.
2. Open ClickHouse, DuckDB, Apache Doris or StarRocks. **Discover** appears alongside the original connection tools. In a former MySQL connection, use **Edit connection** to select the actual compatible engine and confirm the existing port. New Doris and StarRocks connections default to 9030. A MySQL connection never opts in automatically.
3. A connection editor chooses **Create log view**, the database, schema when available, table, timestamp and message. Review the three-row sample and suggested mappings. For integer times, select the Unix unit explicitly. Configure a non-null unique ID for reliable pagination, a Trace ID for correlation and attributes for JSON paths.
4. Choose a named view, search, filter and drag across a histogram interval. Open a record to inspect attributes, neighboring logs or the same trace. **Open in SQL Console** creates an unexecuted draft for users with SQL access.
5. Search state and layout are private to each member and view. Multiple named views can use the same table. Removing a view deletes its configuration and personal states. Disabling, upgrading and reinstalling retain these records. No operation mutates the source table.

For named views shared across devices, members must use the same self-hosted Dory database. Desktop stores the configuration in the local workspace. No data is synchronized to a cloud service by the extension.

## Configuration and access

The [example manifest](../../tests/fixtures/apps/extension/dory.manifest.json) uses `type: "connection"` and `apiVersion: 1`. Discover targets `clickhouse`, `doris`, `duckdb` and `starrocks`. Include the same target and permissions in the signed catalog so users can review them before installation. The host serves the Vite build in an isolated frame. The [backend](guide/en/backend.queries.md) reads configured views through the host for search, histograms, field statistics, surrounding logs, same-trace events and the latest event. The page continues to manage views, personal state and SQL Console handoff.

Discover requests `schema.read`, `data.read` and `data.aggregate` for exploration. Creating, editing and deleting shared views also require `views.manage` and connection edit rights. The SQL Console action requires `workspace.openSqlConsole` and SQL read access. The UI uses the capabilities granted to the current session. The server checks every operation independently.

The route is `/{organization}/{connectionId}/apps/{appId}/{viewId}`. The signed page ID in the route and the UUID of a user-created log view serve different purposes. See the [SDK examples](api.md) for storing private state for each.

The server checks organization, authenticated login, source access, installation, version and connection configuration. A reader can describe tables already bound to a shared view. Editors can browse metadata, preview a selected table and modify bindings. A query supplies a view UUID, never a table or SQL text. Dory resolves the saved source and authorizes each operation, including SQL handoff. See [query semantics and real-engine tests](connection-app-queries.md) for timestamp precision, JSON and VARIANT compatibility, cursor limits and cancellation.

## Acceptance

Use a disposable workspace and a local test key. Never publish a catalog signed with this key. Follow the [Desktop test build steps](README.md#run-acceptance) to build Dory with the matching public key. In an independent Discover checkout, run the following after setting `DORY` to the absolute host checkout path.

```sh
npm ci --ignore-scripts
npm run typecheck
npm test
npm run pack:app -- --version 0.3.0 --revision 1 --key "$DORY/.tmp/p0-ed25519.pem" --output dist/release
npm run pack:app -- --version 0.3.1 --revision 2 --key "$DORY/.tmp/p0-ed25519.pem" --output dist/release-v2
```

From the Dory root with `DISCOVER` and `STUDIO` set to their respective checkouts and `DORY_WEB_TEST_IMAGE` set to a Linux image built from this tree, run the matching commands.

```sh
yarn workspace @getdory/app-protocol test
yarn workspace @getdory/app-sdk test
yarn workspace @dory/app-host test
(cd apps/web && yarn tsx --test scripts/tests/connection-app.test.ts)
node scripts/acceptance/discover-desktop.mjs "$DISCOVER" apps/electron/dist/mac-arm64/Dory.app release "$STUDIO"
DORY_DISCOVER_TEST_PUBLIC_KEY=.tmp/p0-ed25519.pub node scripts/acceptance/app-web-smoke.mjs "$STUDIO" "$STUDIO/.tmp/fixtures" "$DISCOVER" release
```

The database test defaults to an in-memory PGlite instance. To exercise PostgreSQL instead, set `DORY_TEST_EXTENSION_DATABASE` to a fresh disposable database. The test runs migrations and inserts fixture rows.

For manual runs of the App platform contracts workflow, set `DORY_DISCOVER_TEST_REVISION` and `DORY_STUDIO_TEST_REVISION` to reviewed 40-character commits from the two independent repositories. Both checkouts must be accessible to the runner. The Linux and signed Desktop jobs exercise both apps against the same host builds.

### Verify signed backend packages in a disposable Linux host

For a narrower check before building a production Web image, prepare a local Node 24 Linux image, Playwright Chromium, OpenSSL, the Dory workspace dependencies, and release candidates from both app repositories. Set `NODE_IMAGE` to an existing image for the architecture under test, and `STUDIO_ARTIFACT` to the matching Linux directory containing `entry.json` and its archive. Discover's `dist` should contain `catalog-entry.json` and its Linux archives. Use only the generated A and B sample databases.

```sh
yarn workspace @dory/app-host build
node --import tsx scripts/acceptance/backend-host-linux.mjs \
    "$NODE_IMAGE" "$DISCOVER/dist" "$STUDIO_ARTIFACT" "$STUDIO/.tmp/fixtures"
```

The runner creates a temporary HTTPS catalog with an ephemeral Ed25519 key. It installs the actual packages inside an offline container, checks each staged page's SDK handshake in a sandboxed Chromium frame, and calls the packaged backend worker through the private App Host socket. Discover runs against 10,000 local DuckDB events through the Dory query compiler. Studio uses its bundled native driver against two read-only sample copies. Repeat for arm64 and x64. Run the full Web smoke test above for authentication, App Center and organization administration.
