# Orders · Work analytics

This read-only API v2 starter uses native Explorer. It includes a deterministic HTTP fixture with 120 stores, 12 months, and one valid and one cancelled order per store per month. Only valid orders count toward revenue.

## Try the example

Use Node.js 24+ and a host and SDK with tabular Work reads. Run `npm install` if you skipped installation. Use `npm run preview` for an offline preview or `npm test` for the temporary loopback HTTP server. The tests require no credentials.

```sh
npm run typecheck && npm run lint && npm run format:check
npm test && npm run check && npm run package
```

To connect the packaged driver to a disposable service, return `{"version":1,"januaryChange":0,"discount":false}` from `GET /snapshot`. Set the connection endpoint to its base URL. Change the version whenever you change the data. The driver rejects cursors for old versions.

## Reuse the protocol

- List the read-only methods under `driver.methods` and `driver.reads` in `dory.manifest.json`. Keep supported standard operations in `driver.capabilities`.
- In `driver/src/orders.ts`, `monthly({table:"orders",status:"valid"})` returns 12 totals using `tableResult`. Their sum is 144000. Only declare `replayable: true` when the original arguments are safe to save and replay as a read.
- `stores({table:"orders",month:"2025-01"})` returns stable pages of 50, 50 and 20 rows. Every page carries the same version, filtered total and unique row key. Work passes the continuation as `doryPage` in a fresh session.
- `search` uses a separate explicit `topK`. A driver limit alone leaves the result partial.
- `describeMetadata` returns `tableMetadata` with declared coverage for Knowledge. The standard `describeTable` still returns a column array. Set `discount` to true and increase the version to expose `discount_amount`.

Use a new app ID and driver ID for your own service. Replace the synthetic data and HTTP adapter, validate arguments, honor cancellation, keep exact decimals and large identifiers as strings, and exclude credentials from results and replay parameters.
