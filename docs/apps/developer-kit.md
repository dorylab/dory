# Build your first Dory App

Use Node.js 24 or later with npm. For integrated debugging install a Developer Kit enabled Dory Desktop on an Apple Silicon Mac. Keep your editor and terminal open. You can start with a browser alone and sample data. No Dory checkout, signing key, database credentials or custom Electron build is needed once the npm packages and Desktop release are available.

For the [portable 1.2.0 kit](https://github.com/dorylab/dory-apps/releases/download/app-kit-v1.2.0/Dory-App-Kit-1.2.0.zip), unpack the archive and run `node /path/to/kit/create.mjs my-events --template event-explorer --yes` in place of the npx command below. The launcher uses the bundled npm packages and a temporary loopback registry. Other dependencies still come from npm. Commit the generated `vendor/` directory and lockfiles for reproducible installs.

For a working example of source aggregation, pagination and Knowledge metadata on Dory 0.45.0+, use the [orders-example template](work.md).

## First ten minutes

| Time     | Action                                                                                                     | What to look for                                                                                                                                                       |
| -------- | ---------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0–2 min  | Create the Event Explorer project below.                                                                   | npm installs the SDK, UI library, compiler and CLI locally.                                                                                                            |
| 2–4 min  | Start development and confirm **Run in Dory**.                                                             | The approval dialog identifies the project directory, app ID and requested permissions. Choose sample data.                                                            |
| 4–6 min  | Search for `timeout`. Open **Inspector**.                                                                  | The sample has 10,000 recent events. The histogram counts 1,000 timeouts. The table shows the first 100 rows. Inspect `views.list`, `data.query` and `data.aggregate`. |
| 6–8 min  | Type a draft without submitting. Change the heading in `frontend/src/App.tsx`. Save it, then edit `frontend/src/styles.css`. | The heading and styles update while the draft stays in place. Introduce a syntax error, review the build diagnostic and fix it.                                        |
| 8–10 min | Run the tests and package commands in a second terminal.                                                   | Review `dist/checksums.json`, `dist/catalog-entry.json` and the platform archives.                                                                                     |

```sh
npx @getdory/create-app@latest my-events --template event-explorer --yes
cd my-events
npm run dev
```

If you do not have Dory installed, run `npm run preview`. Use the printed localhost URL in a regular browser. Keep the terminal running while debugging. Closing a browser tab leaves the CLI running. Press **q** or **Ctrl+C** to end it.

The setup wizard runs interactively if you omit `--template` and `--yes`. Choose `remote-driver` or `directory-driver` for a [data source in Explorer](guide/en/datasource.md). Choose `event-explorer` for an existing connection or `local-notes` for a data source with a custom page. Use `blank` or `blank-datasource` for a minimal page. Projects with custom pages include React and Vite. For those projects start with `frontend/src/App.tsx` and `dory.manifest.json`.

## What the six npm packages do

| Package                 | Use                                                                                                     |
| ----------------------- | ------------------------------------------------------------------------------------------------------- |
| `@getdory/create-app`   | Create a project with npm.                                                                              |
| `@getdory/app-kit`      | Run the project-local `dory-app` commands.                                                              |
| `@getdory/app-ui`       | Use [DoryProvider, hooks, tables and controls](../../packages/app-ui/README.md) with Dory theme tokens. |
| `@getdory/app-sdk`      | Call `app`, `catalog`, `data`, `driver`, `workspace`, `views`, `storage` and `backend`.                 |
| `@getdory/app-backend`  | Define shared contracts and typed handlers that run on demand.                                          |
| `@getdory/app-protocol` | Validate manifests and type your driver and query requests.                                             |

Remote drivers use API v2. Directory drivers and connection extensions use [API v1](api.md). Package versions change independently. A connection app declares target engines and permissions. A data source declares its driver, capabilities and methods. Check the effective capabilities in `dory.app.getContext()` before showing optional actions.

## Add a backend

Use `--backend typescript` with a Vite template or run `npx dory-app add backend --language typescript` inside a project. Share the procedure types in `shared/contract.ts`, implement handlers in `backend/src/index.ts` and declare per-method access in `dory.manifest.json`. Run `npm run generate` and import `BackendMethods` as a type from `@dory/generated`. See [generated types](guide/en/backend.generated.md). Run `npm run preview` to test with sample data and mock services or `npm run dev` to pair with Desktop. Dory executes the compiled JavaScript in isolated QuickJS runtimes and mediates access to host capabilities.

Read the walkthrough in [English](guide/en/backend.md), [简体中文](guide/zh/backend.md), [日本語](guide/ja/backend.md) or [Español](guide/es/backend.md). Run `npx dory-app docs backend.contracts --locale en` for the version shipped with the project.

## Work with a real table

A connection app starts with an isolated DuckDB sample in Desktop. Open the source picker in the development toolbar. Choose a compatible connection, database and table, then check the time field, precision and message mapping. Confirm the temporary grant. Only users with the required read and connection editing permissions can grant access. The existing connection stays in Dory. The iframe receives SDK results and has no access to credentials.

The grant covers one table through a temporary view. Debugging cannot change shared views. Switch back to the sample to revoke access. Changing the data binding clears development storage. Reader simulation can only reduce the current permissions. The browser preview uses an in-memory adapter and samples only. Verify database-specific behavior in Desktop.

## Start with the built-in Explorer

Use kit 1.1.0+ with a host supporting Explorer drivers (0.44.0+). Set up Node.js 24, then run these commands in an empty parent directory.

```sh
npx @getdory/create-app@latest my-db --template remote-driver --yes
cd my-db
npm test
npm run check
npm run package
```

Choose `directory-driver` for directory storage. Replace the sample `items` operations with database calls. Keep the manifest capabilities and native handlers aligned. The SDK validates requests and results, and the host performs Work approvals and read-back. See [Data source apps](guide/en/datasource.md) and [Work access](work.md).

## Work on a driver with a custom page

```sh
npx @getdory/create-app@latest my-notes --template local-notes --yes
cd my-notes
npm run dev
```

Check the 123 sample notes, page forward and open the built-in Explorer. The app calls `data.scan` and a driver method named `countPinned`. Saving `driver/src/index.ts` restarts the CLI child process and reconnects the page. Use **Restart driver** after a crash. Run `npm run dev -- --directory /path/to/test-copy` to supply another fixture directory in Desktop.

Run only trusted project code. A project driver runs with your operating system permissions. The CLI passes a selected directory to the driver. This directory is **not** a filesystem sandbox. Dory never installs the development driver. Browser preview of a data source also executes that project's local driver against its fixtures.

## Debug and recover

- **Inspector** shows recent request names, status, duration, row counts, errors, declared and granted permissions, temporary storage and driver controls. Request summaries omit parameters and result values. The storage tab shows values your app explicitly saved.
- Test a different locale, toggle the host theme, reload the page or open a browser preview. A React edit that changes hook order can reset component state. Changes to page entries, shared modules or the Vite configuration reload the page. Manifest changes require fresh approval.
- Use **App Center → Development** to reopen a running project. Stop it from the toolbar or the terminal. Development approval is temporary. The installed catalog, shared views and personal settings are separate.
- Run `npm run doctor` if no project appears. Check your Desktop version and use `npm run dev -- --desktop --channel beta` for Dory Beta. Older hosts may ignore development URLs. Use **b** for browser preview, **r** to reload and **d** for diagnostics.
- Desktop receives complete build snapshots over a private local socket. Development links contain a session ID only. The host serves each approved frame from an isolated `dory-app://` origin and uses the normal SDK handshake. Do not paste pairing or preview URLs into shared logs.

## Package for review

```sh
npm test
npm run check
npm run build
npm run package
```

Use a unique publisher and app ID before submission. A connection app can package Desktop and Linux x64/arm64 from one workstation. The Web export uses the app ID and version in its URL prefix. Run packaging for a data source on each target OS and architecture. Include its target-specific runtime dependencies. Inspect the checksums and replace the placeholder catalog URLs during release preparation.

The CLI creates **unsigned artifacts**. For private use, keep the `local.*` ID and [install the build or package directly](local-install/en.md). App Center requires explicit approval, independent of development pairing. Platform admins and Docker organization owners and admins can import apps for the entire instance. Public distribution still requires review and a signed catalog. Headless remains disabled.

## Existing projects

Log Viewer and LanceDB Studio use React, Vite, TypeScript and a Dory backend. Install dependencies at the project root. Run `npm run dev` from there. LanceDB Studio keeps its native dependencies in `driver`.

Use a fresh [standard project](guide/en/project.structure.md) with `schemaVersion: 2` and `apiVersion: 1`. Earlier project layouts and packages are rejected. Keep `dory.config.json` local to the toolchain. The [browser preview](guide/en/frontend.hmr.md) uses native Vite HMR on a separate loopback origin. Desktop pairs with the CLI and receives isolated snapshots. Both use `vite.config.ts`. See the [command reference](../../packages/app-kit/README.md).

## Maintainer verification before publication

Download the `dory-app-kit` workflow artifact or run `node scripts/pack-app-kit.mjs` in a checkout with dependencies installed to assemble a portable candidate in `.tmp/dory-app-kit/`. For a clean install test, run `node --import tsx scripts/acceptance/app-kit-smoke.mjs`. It packs all six npm packages, starts a loopback registry scoped to `@getdory`, runs npx in a fresh temporary directory and checks the templates with the host archive verifier. No npm credentials or public release are required. For hot refresh stress testing run `DORY_HOT_UPDATES=100 node --test packages/app-kit/tests/hmr.mjs` after building the SDK and UI packages and installing Playwright Chromium.

Run the smoke test a second time with `KIT_BACKEND=1` for the four full-stack combinations. Set `KIT_E2E=1` after installing Chromium to include each generated project's own Playwright test. Set `KIT_CANDIDATE` to the absolute directory of the reviewed tarballs to reuse a specific build.

For a signed Apple Silicon build run `node --import tsx scripts/acceptance/app-kit-desktop.mjs apps/electron/dist/mac-arm64/Dory.app`. Optional final arguments are the paths of independent Log Viewer and LanceDB Studio projects with dependencies installed. The test uses a new guest profile and a disposable DuckDB file. For the full benchmark, set `KIT_BACKEND=1 KIT_EDITS=30 KIT_BACKEND_EDITS=30`. The harness reports first-edit latency separately, warms each path with three edits, then measures file write to visible heading for React and file write to verified host activation for Backend. CLI compilation time excludes transport and the host probe. Compare the 95th percentiles on an otherwise idle machine.

Publish reviewed npm tarballs in dependency order, starting with protocol, then backend, SDK, UI, kit and finally the scaffolder. Verify the integrity of the exact tarballs against the independent app lockfiles. Coordinate the npm release with a Developer Kit enabled Desktop build.
