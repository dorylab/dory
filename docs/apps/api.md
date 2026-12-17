# Dory App API

Use one browser SDK for both kinds of app. The manifest describes what the app adds. The session reports what the current user can do.

| Manifest field     | Meaning                                                                   |
| ------------------ | ------------------------------------------------------------------------- |
| `schemaVersion: 2` | Format of the manifest document                                           |
| `apiVersion: 1`    | Directory drivers and connection pages                              |
| `type`             | `datasource` provides a driver, `connection` extends existing connections |
| `apiVersion: 2`    | [Remote drivers](remote-datasources.md) and their workspace pages |
| `version`          | Independent release number of the app, for example `0.3.2`                |
| `minHostVersion`   | Optional minimum Dory release required by the app                         |

Start with the [Dory App Developer Kit](developer-kit.md). The public packages for this release are `@getdory/app-sdk@1.0.0`, `@getdory/app-protocol@1.0.0` and `@getdory/app-backend@1.0.0`. Independent apps pin npm versions and integrity hashes in their lockfiles. Keep host source and credentials outside the app bundle.

## Choose a type

- **Data source** — [full example](../../tests/fixtures/apps/memory/dory.manifest.json) and [composed example](../../tests/fixtures/apps/memory/dory.composed.manifest.json). Declare one driver, its fields, standard `driver.capabilities` and custom `driver.methods`. The CommonJS driver exports [AppDriver](../../packages/app-protocol/src/index.ts). Its `hello()` returns `protocolVersion: 1`, capabilities and methods. This version is specific to the native driver transport. Dory intersects the manifest, handshake, connection capabilities and user access.
- **Connection** — [example](../../tests/fixtures/apps/extension/dory.manifest.json). Declare `target.drivers` and `permissions`. Use composed navigation with unique page IDs and paths. Dory adds pages to compatible connections and keeps the default page and built-in tools.

Both types support an optional [backend](guide/en/backend.md). The host validates the [shared contract](guide/en/backend.contracts.md) and grants each method access to the services it needs. Import `BackendMethods` as a type from `@dory/generated`. Use `createDoryApp<BackendMethods>()` and check `context.backend?.methods` and `context.backend?.services` before exposing optional actions. See [calling a backend from a page](guide/en/api.backend.md).

For [embedding and reranking](retrieval-ai.md), check `context.backend?.ai` before enabling controls. Use `dory.ai.openSettings()` to configure providers and `dory.ai.authorize()` to request consent. Call `ctx.ai.listModels()`, `ctx.ai.embed()` and `ctx.ai.rerank()` from dedicated backend handlers. The host keeps the credentials and enforces the approved field projection.

Full mode gives the app control of its own view navigation. In composed mode Dory puts available built-in views first, followed by local pages in manifest order. Declare the built-in views in the manifest and use `context.availableBuiltinViews` to check which ones this connection allows. Use `dory.workspace.openView()` to open the corresponding view. A data source can expose its snapshots in the native SQL Console and its tables in Explorer when it supports the required operations.

## Connect a page

```ts
import { createDoryApp } from '@getdory/app-sdk';

const dory = await createDoryApp();
await dory.app.ready();
const context = await dory.app.getContext();
const canEdit = context.capabilities.includes('views.manage');
const canOpenSql = context.capabilities.includes('workspace.openSqlConsole');
```

Call `ready()` before reading context or data. The install probe only acknowledges readiness. Read `context.appType`, `context.workspaceMode`, `context.capabilities` and `context.methods` to render the current session. The host checks each operation independently. Reconnect on a new page or session and call `dory.app.dispose()` on teardown. Pass `{ signal, timeoutMs }` as request options to cancel pending work or set a timeout.

| SDK group   | Operations                                                                                      |
| ----------- | ----------------------------------------------------------------------------------------------- |
| `app`       | `ready`, `getContext`, `getTheme`, `getLocale`, `onThemeChange`, `dispose`                      |
| `catalog`   | `listTables`, `describeTable` and, for connection editors, `listDatabases` and `preview`        |
| `data`      | `scan` for data sources. Structured `query`, `aggregate` and `explainQuery` for connection apps |
| `driver`    | `invoke` for a negotiated custom method of a data source                                        |
| `backend`   | `invoke` for a single result and `stream` for progressive calls with cancellation               |
| `workspace` | `openView` and `saveResults` for data sources, or `openSqlConsole` for a connection app |
| `views`     | `list`, `create`, `update`, `remove` for shared named views on a connection                     |
| `storage`   | `get` and `set` for private JSON state, up to 64 KiB per document                               |

## Browse a data source

```ts
const saved = await dory.storage.get();
const tables = await dory.catalog.listTables();
const table = tables.find(name => name === saved.table) ?? tables[0];
if (table) {
    const columns = await dory.catalog.describeTable(table);
    const page = await dory.data.scan({ table, columns: columns.slice(0, 3).map(column => column.name) });
    await dory.storage.set({ table, nextOffset: page.nextOffset });
}
```

For an installed Desktop data source with `data.scan`, check `context.canSaveResults` before showing a save action. On a user click, hand the selected rows to Dory.

```ts
await dory.workspace.saveResults({
    name: 'stories',
    columns: ['title', 'score'],
    rows: [{ title: 'Example', score: 42 }],
});
```

The promise resolves when the dialog opens. Dory keeps the destination, paths, credentials and outcome private. The user can save a new CSV, JSON, SQLite or DuckDB file, or continue in the import wizard to create a table or append rows. File export requires export permission. Registering a new database connection is optional and requires connection creation permission. Existing destinations use import permissions. Unsupported hosts can omit the context flag.

Send 1 to 10,000 rows with up to 512 unique columns and keep the whole request under 4 MiB. Values may be strings, finite numbers, booleans or null. Include all selected rows across pages.

A scan defaults to 50 rows and stops at 200 rows or 4 MiB. Use `hasMore` and `nextOffset` because a page can end early. Request large values on demand. Save `table` when the selection changes. A link to a different table starts with only that table to avoid restoring another table's selection. To show the current table in a declared Explorer view, call `dory.workspace.openView({ view: 'dory.explorer', params: { table } })`.

### Desktop collection sessions

On macOS, Dory Desktop handles the negotiated `browserSession` and `collectWithBrowser` methods for OpenCLI Studio (`local.opencli-studio`) in its workspace. The host selects a site from a fixed list and isolates browser storage by user, organization, application, connection and site. Login is interactive and runs in a separate window. The native driver receives a single-use local endpoint in the optional third argument of `invoke` for one collection. The workspace cannot supply this context or select a URL. Check availability with `browserSession` and `{ action: 'status' }` before offering login controls. External Chrome is an explicit choice.

## Query a configured connection

```ts
const [view] = await dory.views.list();
if (view) {
    const to = Date.now();
    const input = { viewId: view.id, from: to - 900000, to };
    const page = await dory.data.query(input);
    const counts = await dory.data.aggregate({ ...input, kind: 'histogram' });
    await dory.storage.set({ from: input.from, to }, { viewId: view.id });
}
```

The host resolves the view UUID to its saved source. Readers with `schema.read` can list shared views and describe their bound tables. Browsing other tables, previewing records and managing shared configurations require `views.manage` and connection edit access. Previewing also requires `data.read`. Updates and deletes carry the saved view's version.

Use `data.read` for structured queries and SQL previews, and `data.aggregate` for histograms and field counts. With `workspace.openSqlConsole` and SQL access, a user action can call `dory.workspace.openSqlConsole(input)` to open the generated query as an unexecuted draft. The SDK accepts structured input only.

`dory.storage.get({ viewId: view.id })` restores the user's state for that named view. Omitting `viewId` addresses the current page. Dory scopes storage to the user, organization, connection and app. Shared views survive application removal. Deleting a shared view also deletes the associated personal states.

See [query semantics](connection-app-queries.md), [Log Viewer acceptance](connection-extensions.md#acceptance) and [packaging and signing](README.md#publish-a-reviewed-catalog).
