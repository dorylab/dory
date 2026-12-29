# Work access for data source apps

Work discovers saved connections to enabled `datasource` apps. A data source can run on Desktop through the private channel between Electron Main and its standalone server, or on self-hosted Web with App Center enabled. A standalone app launch without a saved connection, a development preview and a connection-page extension do not create a Work source.

## What existing drivers get

Work checks the organization, user, source policy, selected Work sources and project scope. Plugin sources are selected as whole connections. Work uses the driver directly for these four operations. The manifest, handshake and open connection must all offer the capability.

| Capability | Read method | Arguments |
| --- | --- | --- |
| `catalog.databases` | `listDatabases` | Empty object |
| `catalog.list` | `listTables` | Optional database |
| `schema.read` | `describeTable` | Table and optional database |
| `data.scan` | `scan` | Table, optional database, columns, offset and limit. Default 20 rows, maximum 50 |

Only pass a database when the driver supports `catalog.databases`. Each call gets a fresh session. Return bounded results and use stateless cursors or offsets for pagination. Work truncates serialized read results above 48,000 characters. Treat a truncated result as a preview.

### Choose the capabilities for a new connection

For a table or collection that works across Work, Chart, Report and Knowledge, start with `catalog.list`, `schema.read` and `data.scan`. A driver with a flat catalog can omit the database name. Dory checks the live capabilities at each connection. You can add specialized reads without adding a Chart, Report or Knowledge adapter.

| Driver output | What Dory can do |
| --- | --- |
| Standard rows or a valid `dory.table.v1` | Retain one snapshot for Work, MCP, charts and reports, with a host-assigned Artifact ID. |
| A partial page or sample | Show a labeled preview. It cannot establish the full distribution or serve as complete report evidence. |
| An explicit top K | Preserve the requested range and any approximation flag. Charts must respect that range. |
| A repeatable, read-only result | Offer manual refresh when the original authorized user can still run the query. Opening a snapshot does not rerun it. |
| Table and field metadata | Bind the connection directly to Knowledge, generate Markdown and check for field changes. |

The model receives a short preview. Use `previewTruncated` for the model's display limit, `pluginSource.scope` for the source's coverage and `dataAvailability` for what was retained. A storage limit can leave only a preview even if the source finished its query.

## Add record operations

A saved connection is sufficient for discovery. Implement the optional methods on `DriverConnection` that the data source supports. Advertise matching capabilities in the manifest, handshake and live connection. Return only the supported subset for a read-only connection. Work creates the tool descriptions, restricts access and manages approvals. No per-app registration or verification method is needed.

| Capability | Method | Arguments | Result |
| --- | --- | --- | --- |
| `data.query` | `query` | `table`, optional exact `id` or scalar equality `filter`, optional `limit` (1–50, default 20) | `{ rows: [{ id, values, version? }], hasMore }` |
| `data.insert` | `insert` | `table, id, values` | `{ affected: 0 or 1 }` |
| `data.update` | `update` | `table, id, version, values` | Same |
| `data.delete` | `delete` | `table, id, version` | Same |

Use the exact table name from `listTables`. A MongoDB table is a qualified collection such as `shop.orders`. An Elasticsearch table is a concrete index. Each row has an opaque ID and, when updates or deletions are supported, a version token. An exact query must return zero or one row. Throw on read errors. Inserts must reject duplicate IDs. Check the expected version before modifying a single record and reject stale writes. Validate identifiers, fields, filters, value types and limits in the driver. Observe the abort signal and report the actual affected count, including zero for a no-op.

For example, a notes driver with query and insert support can declare the following fields inside `driver`.

```json
{
    "capabilities": ["catalog.list", "schema.read", "data.scan", "data.query", "data.insert"],
    "methods": []
}
```

A query for `{"table":"notes","id":"n1"}` might return `{"rows":[{"id":"n1","values":{"text":"Hello"}}],"hasMore":false}`. Work uses this same method for read-back. Optional specialized reads such as aggregation can be listed in `driver.methods` and described in `driver.reads` as `{ "method": "aggregate", "description": "..." }` entries. Keep them bounded and read-only. Never route a change through `invoke`.

## Share results with charts, reports and Knowledge

For the analysis helpers in App Kit 1.2.0, set `minHostVersion` to `0.45.0` or later. Keep the existing app and driver IDs when upgrading. Install the compatible host before the driver. Check both existing connections and new ones after an upgrade.

Work can turn standard `scan` and `query` pages into table snapshots. It keeps the returned values and infers basic types. An empty page can use `describeTable` for its schema. A nonzero offset, `hasMore: true` or an inconsistent total leaves a partial result. Legacy offsets alone cannot guarantee a stable snapshot across sessions. For a filtered aggregate, compute it at the data source whenever possible.

For a custom query, aggregate, search or vector retrieval, declare a read-only method in both `driver.methods` and `driver.reads`. Advertise it at runtime. Return the value of `tableResult` from your `invoke` implementation. This example groups valid orders at the source.

```ts
import { tableResult } from '@getdory/app-protocol/driver';

return tableResult({
    columns: [
        { name: 'month', type: 'TEXT' },
        { name: 'amount', type: 'DECIMAL(20, 2)' },
    ],
    rows: [{ month: '2025-01', amount: '12000.00' }],
    scope: 'complete',
    version: 'orders-revision-5',
    replayable: true,
});
```

The helper validates a `dory.table.v1` envelope. Supply the ordered, unique columns even for zero rows. Every row must have exactly the named cells. Use JSON values, explicit nulls and strings for exact decimals or large integers. Never include credentials, source identities or evidence IDs. Work binds those identities itself. Ordinary custom JSON remains available as a read response. A malformed or truncated envelope cannot become an analysis snapshot.

Use `scope: 'complete'` only when all requested rows or groups were computed. Mark timeouts, samples, system limits and uncertain results as `partial`. For a user request for the top K matches, pass the requested K separately as the Work or MCP tool's `topK` in addition to the driver's arguments. Return `scope: 'topK'`, `topK`, the rank and any distance or score columns. Set `approximate: true` for an approximate index. The host requires the requested K, declared K and returned count to agree. A top K result describes only the ranked subset.

A replayable method must be safe to repeat without side effects, using the original non-secret arguments and a fresh authorized connection. Opt in with `replayable: true`. Leave this out for temporary handles and other non-repeatable reads. Work keeps a fixed snapshot for the chart and report. An explicit refresh creates new evidence and leaves historical versions intact.

For a SQL-backed read, declare `sql.execute` and use the `sqlRead_` prefix on the specialized method. Check the requested fields and build a bounded read in the driver. Work checks the live SQL permission before exposing or running it. Never expose a `sqlWrite_` method through `driver.reads`. The built-in `executeSql` path accepts only a single supported read statement, including simple grouped aggregates. It saves a fixed snapshot. Use a structured read to support refresh. A clipped result or an explicit SQL limit or offset cannot establish completeness.

On self-hosted Web, keep the existing `DS_SECRET_KEY` stable across restarts and workers. The host encrypts private replay parameters with that key. A missing or changed key can prevent a later refresh. An empty, failed or incomplete refresh leaves the old snapshot in place.

### Continue stable pages

Use `tableContinuationSchema.optional()` on the `doryPage` argument of a custom method. The first request has no cursor. Each page returns `scope: 'partial'`, a stable snapshot `version` and a `page` with the zero-based offset, exact filtered total, unique row key and optional next cursor.

```ts
return tableResult({
    columns: [{ name: 'store', type: 'TEXT' }],
    rows: [{ store: 'shop-1' }],
    version: 7,
    scope: 'partial',
    page: { offset: 0, total: 2, rowKey: 'store', nextCursor: 'page-2' },
});
```

The host reopens the same connection and method with the same arguments plus `doryPage: {cursor: 'page-2', version: 7}`. A continuation must work in a new session. Validate the cursor against the original filter and snapshot, reject expired cursors, and omit `nextCursor` on the last page. Keep the version, columns, key, total and replay policy constant. Gaps, repeated keys or cursors, truncation, changed snapshots or mismatched totals prevent completion. A failed authorization or cancelled read aborts the chain.

The host checks a maximum of 5,000 rows, 128 pages, 2 MiB of serialized pages and 10 seconds between the start of collection and completion. Each read still has the 48,000-character transport limit. Only a bounded preview goes to the model. A preview of a complete stored result and an incomplete source result have different meanings.

For a small, bounded query, `await tableResultPage({ identity, columns, rows, pageSize: 50, doryPage, replayable: true })` builds these pages for you. Import it from `@getdory/app-protocol/driver`. Use a stable identity containing the operation, source and query arguments except the cursor. Recompute the same ordered rows in each new session. The helper binds the version to the identity, page size, schema and values. A change invalidates the continuation. Pass `partial: true` if the source only supplied a sample. For a large table, aggregate at the source or use a native immutable snapshot with a stateless cursor.

### Describe fields to Knowledge

Keep `schema.read` and the original array result of `describeTable` for Explorer. To advertise metadata completeness, add `describeMetadata` to `driver.methods` and `driver.reads`. For Work's `describeTable` with `metadata: true`, the host passes only `{ table, database? }` to the new method. A legacy driver receives its original `describeTable` call with no new arguments.

```ts
import { tableMetadata } from '@getdory/app-protocol/driver';

return tableMetadata({
    columns: [{ name: 'amount', type: 'DECIMAL(20, 2)', nullable: false }],
    coverage: 'complete',
    origin: 'declared',
});
```

Use `origin: 'sampled'` for inferred fields and `coverage: 'partial'` when the field list is incomplete. A sampled, partial or legacy list cannot establish that a missing column was deleted. Knowledge uses this metadata independently from the query rows. A schema check does not overwrite Markdown.

Checks run on demand by default. Work can recheck stale metadata after one hour. Users can enable a daily check per source. A check reads metadata for up to 64 tables within 90 seconds. On Desktop, scheduled checks resume for the matching account and workspace. The user requests a Markdown preview, edits or discards it, then saves against the current document revision. A concurrent edit requires a fresh comparison.

### Test an unregistered driver

The `orders-example` starter includes a read-only HTTP fixture, source aggregation, stable pagination, search and declared metadata. It needs the matching developer kit and host from this checkout. From the repository root, run the following commands on macOS arm64 or a supported Linux runner.

```sh
yarn workspace @dory/app-host build
node --import tsx scripts/acceptance/app-kit-orders.mjs --web
```

The test packages the starter with two different IDs, loads each archive into a temporary App Host and checks 120 stores over three pages. On macOS it also runs an isolated Electron Main, a standalone Work test child, the real driver utility process and a disposable PGlite database. The `--web` option runs the Web integration test before cleanup. Add `--keep` to retain the projects for a separate run.

For the Web integration test, set `PROJECTS` to the printed temporary directory. Only use the archives you just built. This test runs against an isolated PGlite instance by default. To exercise PostgreSQL separately, set `DORY_TEST_PLUGIN_POSTGRES_ADMIN_URL` to a disposable test server where the runner can create and remove its own test database.

```sh
cd apps/web
east=$(find "$PROJECTS/revenue-east/dist" -name '*.doryapp')
west=$(find "$PROJECTS/revenue-west/dist" -name '*.doryapp')
DORY_TEST_ORDER_ARCHIVES="$east,$west" node --import tsx --test scripts/tests/plugin-results.live.test.ts
```

### Verify existing driver packages

From the repo root, run `node --import tsx scripts/acceptance/app-analysis.mjs` after building App Host. Supply one or more absolute paths in `DORY_TEST_<SOURCE>_ARCHIVE`. For remote drivers set `DORY_TEST_<SOURCE>_FIELDS` to the connection form fields as a JSON object of strings in the test environment. Keep credentials out of the plan and source tree. Local directories must be direct children of a disposable `DORY_APP_DATA_ROOT`. The harness installs and runs trusted native code and automatically acknowledges the UI probe in its isolated host. Use the plugin's browser tests for UI verification.

| SOURCE | Disposable fixture | Reads exercised |
| --- | --- | --- |
| MONGO | Collection `shop.orders` | Aggregation and find |
| ELASTIC | Index `orders` with keyword fields for month, store and status | Bucket aggregation and search |
| DATABEND | FUSE table `dory_fixture.orders` with period instead of month and additional id, precise and note columns | Structured aggregation, rows and read-only SQL |
| WEB | Directory `webdata` with `DORY_TEST_WEB_TABLE` naming a saved snapshot with 20 distinct titles and numeric scores | Local snapshot, eight rows per page |
| LANCE | Directory `lance` with the 123-row products fixture, unique id, name and three-dimensional vector | Projection and top ten vector matches |

For the three remote sources, use the twelve months of 2025 as `YYYY-MM`, each with 120 distinct stores, `status = 'valid'` and `amount = 100` per store. The tests check 144,000 in aggregate, 12,000 for January, unique keys, metadata origin, chart and report references, and allowed or refused refresh. The same PostgreSQL environment option works here.

For a different driver, set `DORY_TEST_ANALYSIS_PLAN` to an absolute JSON file path and run `node --import tsx --test scripts/tests/plugin-analysis.live.test.ts` from `apps/web`. The plan is an array of cases validated by that test. Each case supplies an archive, a directory or the name of a connection-fields environment variable, the expected table metadata and the queries to verify. No product registration is required.

## Verify a completed change

Work requires `data.query` before exposing a record mutation. After the host executes an approved change, it saves the affected count and performs a fresh exact read. The host compares the requested fields, or confirms absence after deletion. A failed, incomplete or ambiguous read cannot confirm success. The model can request the bound check once and sees only its outcome. If the model is unavailable, the host completes the same check directly. Verification never retries the write.

For tables with snapshot-scoped row IDs, also declare `data.snapshots` and `schema.read`. Queries accept an optional positive integer `version` and return a page-level `version` and `total` for the whole table before filtering. Without a version, read the latest snapshot. All mutations require the current table version. Inserts omit the ID and include every field. Updates and deletes use the internal row ID from the same version. Work compares adjacent snapshots, allowing a relocated row and requiring a unique match. A version gap or truncated candidate set leaves the result unconfirmed.

Legacy `driver.work`, `workWrite_*` and `workVerify_*` remain supported for already installed apps. Build new drivers against the updated protocol and release them only to compatible hosts. Earlier hosts reject the new capability names and `driver.reads`.

## Try it in Work

1. Install the app, create a connection and select it in Work. In read mode, ask Work to find a note by ID.
2. Choose **Ask before writing** and request a new note. Review the target, method and JSON arguments before approving. Reject a second proposal and verify that it did not create a note.
3. Verify that reusing the same approval fails. Changing the connection configuration or plugin version must invalidate pending changes. Test only against disposable data.

Work exposes `pluginSource` (MCP `dory_plugin_source`) for `list`, `describe` and `read`. Use the connection ID, method name and a JSON object serialized as the `args` string, up to 16,384 characters. No driver-specific tool registration is needed.

Writable connections require Work write access, source write access and the existing database read/write grants. Work exposes `pluginWrite` only on a writable turn. The equivalent local MCP tool `dory_plugin_write` requires the live Work grant. An ordinary MCP token cannot authorize it. One proposal per connection per user message is supported. Ask mode requires approval, full access executes immediately, and read-only mode disables both. An uncertain result requires checking the target before another attempt.
