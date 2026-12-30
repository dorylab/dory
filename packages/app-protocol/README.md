# @getdory/app-protocol

<!-- app-docs -->
[English](https://getdory.dev/docs/apps/manifest) · [简体中文](https://getdory.dev/zh/docs/apps/manifest) · [日本語](https://getdory.dev/ja/docs/apps/manifest) · [Español](https://getdory.dev/es/docs/apps/manifest)
<!-- /app-docs -->

Runtime schemas, types and driver contracts for Dory App APIs v1 and v2. Import `defineDriver` from `@getdory/app-protocol/driver` to share the connection lifecycle and validate operations. See the [data source guide](https://getdory.dev/docs/apps/datasource). Validate a released schema 2 manifest before loading code. Use `@getdory/app-protocol/core` for environment-neutral types. Use the browser SDK for calls from a page.

```ts
import { manifestSchema, localizedViewTitle } from '@getdory/app-protocol';
import input from './release/dory.manifest.json' with { type: 'json' };

const manifest = manifestSchema.parse(input);
for (const page of manifest.workspace.views) {
    if ('path' in page) console.log(localizedViewTitle(page, 'ja'));
}
```

Declare one app type, `connection` or `datasource`. The driver protocol has a separate version. Run `dory-app docs permissions` to review the session checks.

## Reviewed mutations and background batches

A data source opts in with `driver.mutations`, `data.query` and the specific record write capabilities it supports. Set `minHostVersion` to at least `0.46.2`. Existing drivers can omit this section. The following fragment declares a notes driver.

```json
{
    "capabilities": ["data.query", "data.update"],
    "methods": ["planArchive", "verifyNote"],
    "mutations": {
        "approval": "always",
        "verify": "verifyNote",
        "batch": {
            "planner": "planArchive",
            "description": "Preview archive with action archive and either ids or selector.folder."
        }
    }
}
```

- `approval` controls single writes in Work. Use `always` for explicit approval even in full mode, or `inherit` to follow Work settings. The workspace confirms manual changes and every batch. The host still checks user, organization, connection, application version, configuration revision and write access.
- Both hooks are optional read-only driver methods. Declare them in `methods` and keep them out of `reads` and `work`. A verifier receives the approved record parameters plus `method` and returns only `{ verdict }` with `matched`, `mismatch` or `inconclusive`. Without a verifier, standard record verification applies.
- The planner receives `{ plan, cursor? }`. Validate the action, options and selector. Support both selector pages and exact ID requests. Return the same mutation for every page and recheck. Use a null cursor only after full coverage. Throw if coverage is uncertain. The example below archives one note and skips a locked note.

```json
{
    "mutation": { "method": "update", "table": "notes", "values": { "archived": true } },
    "items": [{ "id": "a", "version": 3 }, { "id": "b", "warning": "locked" }],
    "cursor": null
}
```

A batch updates or deletes records in one table with stable string IDs and opaque string or integer versions. Snapshot-only drivers can use single mutations. An update may include `timeOffsetsMs` mapping extra fields to nonnegative offsets from the batch approval time in Unix milliseconds. Exact pages contain up to 50 IDs and must return each input in order without a cursor. Selector pages can return up to 1,000 items. The host deduplicates up to 100,000 records, freezes the operation, then rechecks each version by ID. Drivers must atomically compare the version during the actual write.

```ts
await api.driver.mutate({ method: 'update', params: { table: 'notes', id: 'a', version: 3, values: { archived: true } } });
await api.driver.task({ op: 'prepare', plan: { action: 'archive', selector: { folder: 'inbox' } } });
const { task } = await api.driver.task({ op: 'status', page: 0 });
```

Render the current preview before offering a confirmation button. It sends `{ op: 'confirm', id: task.id, offset: task.offset }` only for a ready batch. Work can propose a plan through `prepareBatch`. Execution always needs workspace approval. Use `stop` or `retry` with the task ID, and `history` for recent summaries. Retry prepares a new preview excluding unknown outcomes. Stopping prevents further submissions without undoing completed writes.

Set `DORY_PLUGIN_BATCH_LIMITS` to an organization ID map such as `{"*":1000,"org_example":100}`. One task is active per user, organization and connection. Live state belongs to the host process. Use sticky routing on multi-instance installations. Idle previews expire after one hour. The audit log holds summaries without record values. A host restart interrupts work and does not replay it.
