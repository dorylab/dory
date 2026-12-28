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
