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

## Add custom operations

Build with a version of the App Protocol that contains `driver.work`. Add these fields inside `driver` in `dory.manifest.json` and increment the app version.

```json
{
    "methods": ["findNote", "workWrite_addNote"],
    "work": [
        { "method": "findNote", "description": "Read one note with {id}, a string." },
        { "method": "workWrite_addNote", "description": "Create one note with {id, text}. Both fields are strings. Existing IDs fail." }
    ]
}
```

Return the same method names from `hello()` and the applicable subset from the connection's `capabilities()`. Omit write methods for read-only connections. Only list safe, bounded reads and dedicated writes in `driver.work`. Generic SQL execution, browser sessions and internal snapshot calls are reserved. Every write must have the `workWrite_` prefix. The host rejects that prefix in ordinary page, backend and read requests.

Implement the driver's `invoke` handler. This example assumes a storage client called `notes` whose create operation rejects duplicate IDs.

```ts
async invoke({ method, args }, signal, context) {
    signal.throwIfAborted();
    if (method === 'findNote') {
        const { id } = z.strictObject({ id: z.string().min(1).max(64) }).parse(args);
        return notes.find(id, signal);
    }
    if (method !== 'workWrite_addNote' || context?.workWrite !== true) throw Error('FORBIDDEN');
    const note = z.strictObject({ id: z.string().min(1).max(64), text: z.string().max(1024) }).parse(args);
    await notes.create(note, signal);
    return { affected: 1 };
}
```

Validate fields and enforce the target in the driver. For updates and deletes, use an expected version and a conditional operation. Never accept credentials, executable fragments, a write flag or a replacement endpoint in tool arguments. The trusted invocation context is supplied separately by the host. Install only trusted drivers. Native plugin code is responsible for honoring the declared read and write contract.

## Try it in Work

1. Install the app, create a connection and select it in Work. In read mode, ask Work to find a note by ID.
2. Choose **Ask before writing** and request a new note. Review the target, method and JSON arguments before approving. Reject a second proposal and verify that it did not create a note.
3. Verify that reusing the same approval fails. Changing the connection configuration or plugin version must invalidate pending changes. Test only against disposable data.

Work exposes `pluginSource` (MCP `dory_plugin_source`) for `list`, `describe` and `read`. Use the connection ID, method name and a JSON object serialized as the `args` string, up to 16,384 characters. No driver-specific tool registration is needed.

Writable connections require Work write access, source write access and the existing database read/write grants. Work exposes `pluginWrite` only on a writable turn. The equivalent local MCP tool `dory_plugin_write` requires the live Work grant. An ordinary MCP token cannot authorize it. One proposal per connection per user message is supported. Ask mode requires approval, full access executes immediately, and read-only mode disables both. An uncertain result requires checking the target before another attempt.
