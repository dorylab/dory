# Testing

Explorer uses `listTables`, `describeTable` and `scan`. For Work writes, implement exact `query` and the supported subset of `insert`, `update`, `delete`. Reject duplicate IDs and stale versions. Return the actual affected count (0 or 1). Work handles approval and reads back the record. Save a connection before testing Work. Preview data alone cannot verify persistence.

Run Vitest and Testing Library locally. Install Chromium only for Playwright or CI.

```bash
npm test
npm run check
npm run build
# For custom pages only
npm run test:ui
npx playwright install chromium
npm run test:e2e
```

Test all four languages, both themes, empty results, cancellation and revoked permissions. Verify a saved edit updates the preview. Record failing commands and untested platforms in the handoff.

See also · [packaging](packaging.md) · [permissions](permissions.md)
