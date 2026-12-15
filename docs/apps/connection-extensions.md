# Connection extensions and Discover

Host API 2 adds signed, static applications to existing SQL connections. A connection extension cannot register a driver, own a connection or change its default page. A Host API 1 data source such as LanceDB Studio continues to use its original protocol and route.

## Install and use Discover

1. Open **App Center**, select **Discover**, check the publisher and requested access, then install. On a self-hosted instance, a platform administrator installs once for all organizations. Desktop keeps installations in the local profile. The existing [runtime switches and catalog trust configuration](README.md) apply. Headless is excluded.
2. Open ClickHouse, DuckDB, Apache Doris or StarRocks. **Discover** appears alongside the original connection tools. In a former MySQL connection, use **Edit connection** to select the actual compatible engine and confirm the existing port. New Doris and StarRocks connections default to 9030. A MySQL connection never opts in automatically.
3. A connection editor chooses **Create log view**, the database, schema when available, table, timestamp and message. Review the three-row sample and suggested mappings. For integer times, select the Unix unit explicitly. Configure a non-null unique ID for reliable pagination, a Trace ID for correlation and attributes for JSON paths.
4. Choose a named view, search, filter and drag across a histogram interval. Open a record to inspect attributes, neighboring logs or the same trace. **Open in SQL Console** creates an unexecuted draft for users with SQL access.
5. Search state and layout are private to each member and view. Multiple named views can use the same table. Removing a view deletes its configuration and personal states. Disabling, upgrading and reinstalling retain these records. No operation mutates the source table.

For named views shared across devices, members must use the same self-hosted Dory database. Desktop stores the configuration in the local workspace. No data is synchronized to a cloud service by the extension.

## Host and SDK

The SDK at version 0.3.0 uses protocol types from version 0.2.0. The signed manifest declares `hostApi: 2`, an explicit connection target and composed views. The [test manifest](../../tests/fixtures/apps/extension/dory.manifest.json) illustrates the minimum format. Include the same target in the signed catalog entry so users see requested permissions before installation. The host serves each static page in an isolated frame. Declare no driver and ship no native dependencies.

```ts
const app = await createDoryApp({ hostApi: 2 });
await app.ready();
const context = await app.getContext();
const [view] = await app.views.list();
if (view) {
    const to = Date.now();
    const input = { viewId: view.id, from: to - 900000, to };
    const page = await app.data.query(input);
    const counts = await app.data.aggregate({ ...input, kind: 'histogram' });
}
```

Call `ready()` before requesting context because the install probe only acknowledges readiness. The host binds the frame to the route `/{organization}/{connectionId}/apps/{appId}/{viewId}`. The signed page ID in the route and the UUID of a user-created log view serve different purposes. Use `workspace.saveViewState(state)` for the active menu page and `workspace.saveViewState(state, { viewId })` for a named view. State documents are limited to 64 KiB.

The server checks organization, authenticated login, source access, installation, version and connection configuration. A reader can describe tables already bound to a shared view. Editors can browse metadata, preview a selected table and modify bindings. A query supplies a view UUID, never a table or SQL text. Dory resolves the saved source and authorizes each operation, including SQL handoff. See [query semantics and real-engine tests](connection-app-queries.md) for timestamp precision, JSON and VARIANT compatibility, cursor limits and cancellation.

## Acceptance

Use a disposable workspace and a local test key. Never publish a catalog signed with this key. Follow the [Desktop test build steps](README.md#run-acceptance) to build Dory with the matching public key. In an independent Discover checkout, run the following after setting `DORY` to the absolute host checkout path.

```sh
npm ci
npm run pack:app -- --version 0.1.0 --revision 1 --key "$DORY/.tmp/p0-ed25519.pem" --output dist/release
npm run pack:app -- --version 0.2.0 --revision 2 --key "$DORY/.tmp/p0-ed25519.pem" --output dist/release-v2
```

From the Dory root with `DISCOVER` set to the independent checkout and `DORY_WEB_TEST_IMAGE` set to a Linux image built from this tree, run the matching commands.

```sh
yarn workspace @dory/app-protocol test
yarn workspace @dory/app-sdk test
yarn workspace @dory/app-host test
(cd apps/web && yarn tsx --test scripts/tests/connection-app.test.ts)
node scripts/acceptance/discover-desktop.mjs "$DISCOVER" apps/electron/dist/mac-arm64/Dory.app
DORY_DISCOVER_TEST_PUBLIC_KEY=.tmp/p0-ed25519.pub node scripts/acceptance/app-web-smoke.mjs "$DISCOVER" --discover
```

The database test defaults to an in-memory PGlite instance. To exercise PostgreSQL instead, set `DORY_TEST_EXTENSION_DATABASE` to a fresh disposable database. The test runs migrations and inserts fixture rows.

For the manually dispatched App platform contracts workflow, set `DORY_DISCOVER_TEST_REVISION` to a reviewed 40-character commit from `dorylab/discover` once that repository is accessible to the runner. The Linux and signed Desktop jobs run both apps against the same host builds. The Studio revision is still required. Leaving the Discover variable unset skips only its external checkout and release tests.
