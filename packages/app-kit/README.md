# @getdory/app-kit

<!-- app-docs -->
[English](https://getdory.dev/docs/apps/cli) · [简体中文](https://getdory.dev/zh/docs/apps/cli) · [日本語](https://getdory.dev/ja/docs/apps/cli) · [Español](https://getdory.dev/es/docs/apps/cli)
<!-- /app-docs -->

Develop a Dory App API v1 or v2 project with Node.js 24+ and npm. For integrated debugging use a Developer Kit enabled build of Dory Desktop on macOS Apple Silicon. Browser preview works without Dory.

```sh
npx @getdory/create-app@latest my-events --template event-explorer --yes
cd my-events
npm run dev
```

Accept the project in Dory. Start with Sample Events, enter text, and edit the heading in `frontend/src/App.tsx`. Compatible edits keep React state. Changes to the entry point, module graph or manifest can reload the page. A failed build leaves the last working bundle visible. Review the error, save a fix and continue. The terminal must stay open.

For a data source, use `--template remote-driver` or `--template directory-driver` (kit 1.1.0+). Both use the host Explorer (0.44.0+) without a frontend project. Use `local-notes` for a custom page. Edit `driver/src/index.ts` to restart your local driver. A developer driver runs as your OS user in a separate CLI child process. Only run development, validation or build commands in trusted projects. The driver is not installed in Dory.

## Commands

Run these through the generated npm scripts.

| Command                                   | What happens                                                                                                                                                |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run dev`                             | Opens Dory via a one-use local pairing link. Falls back to a sample browser preview when Desktop cannot launch.                                             |
| `npm run dev -- --desktop --channel beta` | Requires Desktop and launches Dory Beta. Stable is the default channel.                                                                                     |
| `npm run preview`                         | Opens an isolated loopback preview with a temporary in-memory sample or the local driver and sample directory. Built-in views and SQL Console require Dory. |
| `npm run doctor`                          | Checks the runtime, project entry points and local Desktop setup.                                                                                           |
| `npm run check`                           | Validates the manifest, workspace, types and any driver handshake.                                                                                          |
| `npm run build`                           | Builds a production UI and stages the driver if present. Use `-- --target web` for self-hosting.                                                            |
| `npm run package`                         | Writes unsigned review archives, SHA-256 checksums and a catalog draft under `dist/`. Use `-- --output DIR` to change the destination.                      |

During development press **r** to reload, **b** to open the browser preview, **d** for diagnostics, or **q** to stop. For browser automation, set `DORY_DEV_NO_OPEN=1` and use the printed loopback URL. Desktop pairing needs the OS launcher. For Desktop, `pairing` means the launch was requested and `connected` means the user approved it. Browser previews emit `ready` with `data.url`. Keep temporary URLs private.

## Data and permissions

Connection apps start with sample data. To debug a real table, select a connection and table in Dory and grant temporary read access there. The browser preview always uses samples. Its in-memory adapter supports the SDK query shape for UI development. Verify actual SQL, database types and authorization in Dory.

Data source apps use `fixtures/data/` for samples. To test your own driver against another directory, run `npm run dev -- --directory /absolute/path`. The driver can access local files. Always use a development copy of your data.

## Standard projects

Use `dory.manifest.json` schema 2. Connection extensions and directories use API v1. Remote fields use API v2. For apps with custom pages, configure Vite in `vite.config.ts` with entry pages in `frontend/`. Native Vite HMR runs in an isolated browser frame. Desktop receives build snapshots over the paired channel. Keep private files out of `frontend/public`.

Use `--backend typescript` when creating a project, or run `npx dory-app add backend --language typescript` at the root of a compatible app. Edit `shared/contract.ts` and `backend/src/index.ts`, run `npm run generate` and use the generated `BackendMethods` in the frontend. Run `npm run typecheck`, `npm run lint`, `npm run format:check` and `npm test` before packaging. Install Chromium only when running Playwright.

Connection apps can package Desktop and Web/Docker artifacts in one run. Package data source apps on each target OS and architecture with matching dependencies. Publishing requires review and the official signing process.

## Private installation

Use an ID such as `local.events` and run `npm run build -- --target desktop` or `npm run build -- --target web`. In **App Center → Install from local files**, select the project root, its `.dory/build` directory, or a matching `.doryapp` from `npm run package`. Production Web requires a platform administrator. Docker also allows organization owners and admins to install for the entire instance. Dory copies the files. To update, increase the version, rebuild and select the new files.

Only import apps from a trusted source. Dory has not verified their publishers. Native drivers run with host permissions. Allow local native drivers separately and confirm each installation, update and rollback.

## Languages and automation

Use `--locale en|zh|ja|es`, `DORY_APP_LOCALE` or the system language. Explicit flags take priority. The browser preview also lets you switch languages.

```sh
npm run --silent docs -- api.data --locale ja --json
npm run --silent docs -- --search aggregate --locale es
npm run --silent check -- --json
npm run --silent preview -- --locale zh --json
```

`dory-app docs` works from any directory without a network connection. Read one JSON result for a finite command and one event per line for dev and preview. Inspect `schemaVersion`, `command`, `event`, `data` and `error.code`. Keep browser preview URLs local. Read the project's AGENTS.md before changing permissions or running a driver.

## AI retrieval in preview

Projects using Dory's retrieval APIs can set `"minHostVersion": "0.40.1"` in `dory.manifest.json`. Browser preview supplies two local fixtures through `ctx.ai.listModels()`. The 64-dimensional `crc32-words-64` model hashes lowercase whitespace-separated tokens and normalizes their counts. The `term-overlap` model ranks the text projected by the driver's `readRerankFields` method. Preview accepts matching `dory.ai.authorize` requests in memory, never reads Dory credentials and makes no AI network requests. Use Desktop or Web to exercise real provider settings and consent.
