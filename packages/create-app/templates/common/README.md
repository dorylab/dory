# Your Dory App

English · [简体中文](README.zh.md) · [日本語](README.ja.md) · [Español](README.es.md)

Use Node.js 24+ and npm. If you skipped installation, run `npm install`. Initial dependency installation may need the network. After installation the documentation works offline.

```sh
npm run docs -- quickstart --locale en
npm run preview -- --locale en
```

Keep the terminal open. Change the English heading in `frontend/src/App.tsx` and save to see Fast Refresh. Switch languages in the browser toolbar. Stop the preview with Ctrl+C.

## Develop with an Agent

> Read AGENTS.md and run this app with sample data. Add [your feature], verify it in the preview and package it locally. Report the preview URL, test results and package path.

The project guide works without an installed Skill. For API usage, run `npm run docs -- api.data --locale en`. For machine output, run `npm run --silent docs -- agent --locale en --json`.

## Connect to Dory

On an Apple Silicon Mac, run `npm run dev -- --desktop` and approve the project in Dory Desktop. Inspect calls, errors and permissions in the development toolbar. Run `npm run doctor` if Dory does not open. Changing the manifest may require fresh approval.

Check `type` in `dory.manifest.json`. Declare minimal permissions and check the actual grants. Never store credentials in the app.

- **connection** adds a tool to an existing connection. In Event Explorer, search for `timeout` in the sample events. Browser preview uses fixtures. To test real data, separately authorize a connection, table and field mapping in Desktop. Query this temporary read-only view with `useViewQuery()`.
- **datasource** runs `driver/src/index.ts` locally with your operating system permissions, including during browser preview. Review the code before running it. The starter reads `fixtures/data/notes.json`. Only use an explicitly approved directory with `npm run dev -- --desktop --directory /absolute/path`. Keep driver dependencies and their lockfile under `driver/`. Read records through the SDK.

## Test and package

Run `npm run typecheck`, `npm run lint`, `npm run format:check`, `npm test`, `npm run check`, `npm run build` and `npm run package`. Inspect the unsigned review archives and checksums in `dist/`. Connection apps package Desktop and both Linux targets together. Data sources use the current platform, with a GitHub Actions matrix for macOS arm64 and Linux x64/arm64.

Set a unique publisher and app ID before submission. App Center requires official review and signing.

## Optional TypeScript backend

Run `npx dory-app add backend --language typescript` once in a frontend project. Edit the Zod contract in `shared/contract.ts`, run `npm run generate` and import `BackendMethods` from `@dory/generated` as a type. Keep implementation code in `backend/src/index.ts`. Use `ctx` for host operations and mock services in `fixtures/services/`. Grant only the required method permissions.

Run `npm run lint`, `npm run format:check` and `npm run test:ui`. For the preview test, install a browser once with `npx playwright install chromium` and run `npm run test:e2e`.
