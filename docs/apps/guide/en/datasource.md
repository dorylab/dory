# Data source apps

Use `remote-driver` for a server (API v2) or `directory-driver` for files (API v1). Both open Dory Explorer directly without a frontend project.

Use Node.js 24+, kit 1.1.0+ and a host that supports Explorer drivers (0.44.0+). Until a compatible host ships, test installation on the development build. For a custom page use `local-notes` or `blank-datasource`.

```bash
npx @getdory/create-app@1.2.0 my-db --template remote-driver --locale en --yes
cd my-db
npm test
npm run check
npm run package
```

With kit 1.2.0 and Dory 0.45.0 or later, try the `orders-example` template to share query results with Work, Chart and Report. Return `tableResult` or `tableResultPage` from declared read methods. Use `tableMetadata` in `describeMetadata` for Knowledge. Report partial results and sampled fields explicitly. Only enable manual refresh for repeatable, read-only queries.

Replace the sample `items` store with a database client. Declare fields, capabilities and methods in `dory.manifest.json`. In `driver/src/index.ts`, pass `manifest.driver` as `features` to `defineDriver` from `@getdory/app-protocol/driver`. Supply `open` and return operations plus `close`. The default connection test opens and closes the client. Propagate cancellation and restrict capabilities for read-only accounts.

Explorer uses `listTables`, `describeTable` and `scan`. For Work writes, implement exact `query` and the supported subset of `insert`, `update`, `delete`. Reject duplicate IDs and stale versions. Return the actual affected count (0 or 1). Work handles approval and reads back the record. Save a connection before testing Work. Preview data alone cannot verify persistence.

The CLI runs trusted driver code with your OS permissions, even for browser previews. A directory argument does not sandbox the process. Use fixtures. Only after approval use `npm run dev -- --desktop --directory /path/to/test-copy`.

See also · [api.driver](api.driver.md) · [api.catalog](api.catalog.md) · [api.data](api.data.md)
