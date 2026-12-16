# Testing

Run Vitest and Testing Library locally. Install Chromium only for Playwright or CI.

```bash
npm test
npm run test:ui
npx playwright install chromium
npm run test:e2e
npm run check
npm run build
```

Test all four languages, both themes, empty results, cancellation and revoked permissions. Verify a saved edit updates the preview. Record failing commands and untested platforms in the handoff.

See also · [packaging](packaging.md) · [permissions](permissions.md)
