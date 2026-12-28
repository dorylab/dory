# Dory Explorer driver

English · [简体中文](README.zh.md) · [日本語](README.ja.md) · [Español](README.es.md)

Use Node.js 24+ and Dory 0.44.0+. Run `npm install` if you skipped installation. Start `npm run preview` for a read-only sample in the browser or `npm run dev` for native Explorer on a compatible Dory Desktop. Press Ctrl+C to stop. Use `npm run docs -- api.driver` for the local API guide.

## Replace the example

Check `apiVersion` in `dory.manifest.json`. The template uses one of these connections.

- **API v2** takes an HTTP base URL in `endpoint`. The example expects a JSON array from `GET /items` and a single JSON object for `POST /items` with 201 for creation or 409 for a duplicate. Preview uses memory. Tests start a temporary loopback server.
- **API v1** takes a dedicated directory with one JSON file per item. For example, `apple.json` contains `{"id":"apple","name":"Apple"}`. Preview reads `fixtures/data/`. Tests use a temporary copy.

Replace the client in `driver/src/index.ts` and operations in `driver/src/items.ts`. Install database dependencies with `npm install --prefix driver <client>`. Set fields and capabilities once in the manifest. Keep pagination, schema checks and cancellation. Dory provides the connection UI, Explorer, Work approvals and read-back. The generated archive includes a passive HTML entry for compatibility.

In a disposable connection, try reading the `items` table in Work and requesting an insert with ID `orange` and name `Orange`. Review the approval card before approving. Confirm the final result by querying the same ID.

## Check and release

```sh
npm run typecheck && npm run lint && npm run format:check
npm test && npm run check && npm run build && npm run package
```

Inspect `dist/`. Commit both lockfiles. In `dory.manifest.json`, replace the `local.*` app ID and `local` publisher and set a unique `driver.id`. Match the version in `package.json` and add a description of 1–1000 characters. On GitHub run **Verify and package** on `main` with **publish** enabled. The workflow builds three targets and attests the archives. Submit the release's manifest and registration JSON for the first App Center review. Compatible updates use automatic signing and publication. Changes to permissions or release sources require review again. Keep private signing keys out of the plugin.
