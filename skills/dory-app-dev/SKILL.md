---
name: dory-app-dev
description: Create, edit, debug, localize, test and package Dory Apps. Use for a Dory App idea, a connection extension, a remote or directory data source driver, a TypeScript backend, a manifest or a preview issue. For live SQL analysis use the separate dory skill.
---

# Dory App development

Use the user's language. Select `references/en/index.md`, `references/zh/index.md`, `references/ja/index.md` or `references/es/index.md` for the topic map. Read only relevant guides. Prefer the project's installed docs if versions differ. From its root, `npm run --silent docs -- project.structure --locale en --json` reads the local reference. Substitute the user's locale.

## Choose the smallest project

Inspect the target directory, AGENTS.md, manifest, config, package scripts and lockfiles. Identify an observable task and an edge case. Preserve user work. Current projects use `schemaVersion: 2` with API v1 for directories and extensions, or v2 for remote fields. For old formats use a fresh project and keep the original intact.

- For an existing connection use `event-explorer` for named view queries or `blank` for metadata. Read `connection.md`. Request only the required drivers and capabilities.
- For a new data source read `datasource.md`. Use `remote-driver` or `directory-driver` with kit 1.1.0+ and host support level 0.44.0+. They use Explorer directly. Use `local-notes` or `blank-datasource` for a custom page. Keep Node and native dependencies in `driver/` with a separate lockfile.
- For multi-step work, persistent business data, service calls or streams, add `--backend typescript` to a compatible Vite template. For a compatible project without a backend use `npx dory-app add backend --language typescript`. For a simple UI omit it.

Use Node.js 24 and npm. After publication, a full-stack example starts with `npx --yes @getdory/create-app@latest my-events --template event-explorer --backend typescript --locale en --yes --json`. For the portable kit use `node /path/to/kit/create.mjs` with the same arguments. Use an unused directory and inspect the result. Third-party npm dependencies can still need network access.

## Build a data source without a frontend

1. Start with `npx --yes @getdory/create-app@latest my-db --template remote-driver --yes --json` or choose `directory-driver`. With a portable kit, replace the npx invocation with `node /path/to/kit/create.mjs`. Check the installed host compatibility first. Use fixtures if the user has an older release.
2. Declare connection fields and capabilities once in `dory.manifest.json`. Use `defineDriver` from `@getdory/app-protocol/driver`. Replace the sample items with native operations. Respect aborts, release native clients and reduce live capabilities for read-only accounts. Keep the manifest free of secrets.
3. Implement `listTables`, `describeTable`, `scan` for Explorer. For writes provide exact `query`, then only supported single-record mutations. Reject duplicate IDs and stale versions. Use `data.snapshots` for versioned table IDs. Work owns approval, model review and read-back. Never add custom writes to `invoke` or generate per-plugin Work tools.
4. Use synthetic fixtures. Run `npm test`, `npm run typecheck`, `npm run check`, `npm run build` and `npm run package`. Exercise cancellation, denied writes and invalid input. Distinguish fixture preview from installed Desktop and self-hosted Web checks. Only use real targets when authorized. Leave user approvals to the user.
5. For authorized distribution read `publishing.md`. Verify three platform packages and provenance. Submit first registrations and sensitive changes for human review. Keep catalog signing in App Center. Return the artifact paths, results and any untested targets.

## Implement and verify apps with custom pages

1. Keep declarations in `dory.manifest.json` and local tooling in `dory.config.json`. For backends read `backend.contracts.md` and `backend.generated.md`. Define Zod schemas once in `shared/contract.ts`. Match method names, allowed views and permissions to handlers in `backend/src/index.ts`. Run `npm run generate`. Import `BackendMethods` as a type from `@dory/generated` in the frontend. Keep generated files untracked.
2. Implement the user scenario under `frontend/src`. Keep one DoryProvider, theme tokens, keyboard access, locale-aware formatting and all four dictionaries. Cover loading, empty and failed states. Use structured queries, segmented field paths and the current driver through authorized APIs. Keep raw SQL, private paths and credentials out of the page.
3. Use synthetic data and `fixtures/services` mocks by default. Development drivers, Vite plugins and local scripts run with the developer's OS privileges. Review unfamiliar code before running it. Get separate authorization for real connections, real directories, external calls, sending data, signing and publishing. Leave host approval to the user. Never request secrets in chat.
4. Start `npm run --silent preview -- --json`. Read events until browser `ready` and use `data.url` locally. Inspect `error.code` on failures. For requested Desktop debugging use `npm run dev -- --desktop`. Never expose pairing links. Open the actual page and test the task, an edge case, both themes and locale switching. Check compatible React edits preserve drafts. After editing a handler, repeat its call without refreshing the page. Confirm the inspector revision.
5. Add relevant tests. Exercise invalid contract inputs, denied operations and stream cancellation where applicable. Run `npm run typecheck`, `npm run lint`, `npm run format:check`, `npm test`, `npm run check`, `npm run build` and `npm run package`. See `testing.md` and `packaging.md` for browser dependencies and platform limits. Check the unsigned archive contains only intended artifacts.

Return working behavior, local preview URL and restart/stop commands, tests and their results, package paths and limitations. Preserve a requested running preview. Distinguish sample tests from real connection or signed-host verification.
