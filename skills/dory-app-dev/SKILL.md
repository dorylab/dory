---
name: dory-app-dev
description: Create, change, debug, localize, test and package Dory Apps with Dory App API v1. Use for a one-sentence app idea, an existing connection extension, a new data source driver, a full-stack TypeScript backend, a Dory manifest, or preview and packaging issues. For live SQL analysis or MCP Agent Runs use the separate dory skill.
---

# Build a Dory App

Work in the user's language. Resolve regional variants to en, zh, ja or es and use English documentation for other locales. Read `references/<locale>/index.md` for the topic map, then open the relevant files only. Prefer the installed project's versioned reference when versions differ.

## Decide what to build

1. Turn the request into one observable scenario and one edge case. Ask only about missing decisions that change the outcome. Inspect the current directory for `AGENTS.md`, `dory.manifest.json`, package scripts and a lockfile. Respect user edits. Extend an existing project in place.
2. For an existing ClickHouse, Doris, DuckDB or StarRocks connection choose `event-explorer` for queries or `blank` for metadata. Read `connection.md`. For a new local format use `local-notes` or `blank-datasource` and read `datasource.md`. Never add a driver to a connection app.
3. Choose `--backend` for multi-step operations, per-connection data, service calls or streaming on either app type. For an existing app lacking a backend run `npx dory-app add backend` from the project. Skip backend setup for a simple UI. Read `backend.md` and `backend.contracts.md`.
4. In a fresh directory check Node.js 24+ and npm. After publication use `npx --yes @getdory/create-app@latest my-events --template event-explorer --locale en --yes --json`, substituting the name, locale and template. For a portable kit use `node /path/to/kit/create.mjs` with the same arguments. Do not overwrite a directory or require a host checkout. If installation fails, report the failing dependency and retry with the available local kit.

## Implement

- From the project root run `npm run --silent docs -- api.data --locale en --json` or search with `--search <term>`. Read the relevant SDK groups, manifest and permissions. Keep the existing lockfile and project-specific commands. In a Next.js app install dependencies in both root and frontend per its guide. Preserve static export and Web base paths.
- Implement the requested behavior, representative synthetic fixtures, loading, empty and error states. Keep the four locale dictionaries aligned. Use Dory theme tokens and locale-aware formats. Add a test for the user's scenario and one for the edge case.
- Request minimum capabilities. Check the session before showing operations. Use typed view queries and segmented paths. Do not pass raw SQL, credentials, secrets or private paths into the frame. Keep shared view writes separate from personal storage.
- Use sample data by default. Ask separately before accessing a real table, a real directory, signing or publishing. Never grant permissions on the user's behalf. Drivers run as local OS processes even in browser preview. Inspect unfamiliar code and scripts before running. Avoid reading user data or changing a real database.

## Backend-specific work

- Reconcile `shared/contract.ts`, `backend/index.ts` and `backend.methods`. Use a type-only frontend import, `backend.invoke` for results and `backend.stream` for async generators. See `api.backend.md` and `backend.streaming.md`. Leave database access in `ctx.data` or the current driver. Use pure JavaScript dependencies compatible with QuickJS.
- Select only the required page IDs, permissions and driver methods. Bind external operations by service alias. Use synthetic `fixtures/services/` by default. A real API, real credentials and sending connection data require explicit authorization. Never read or generate a production token. See `backend.services.md` and `backend.permissions.md`.
- Test an invalid input, a denied operation and cancellation during streaming. Check one backend edit in preview and verify the private bundle and contract are present in the archive outside the static UI tree. See `backend.testing.md`.

## Verify and deliver

1. Run `npm run --silent preview -- --json` and keep the process active for handoff. Read newline-delimited events until browser `ready`, use `data.url` locally and check for `error.code`. Never share pairing links, credentials or session keys. Use `npm run dev -- --desktop` for an explicit Desktop request and leave approval to the user.
2. Open the actual page in a browser. Exercise the primary interaction, empty result, locale change and refresh. Verify theme and denied controls where supported. Edit a component to check Vite refresh or wait for a successful static Next.js reload. Do not claim a UI check based on an HTTP status alone.
3. Follow project scripts. Run available typecheck, lint, `npm test`, `npm run check`, `npm run build` and `npm run package`. Fix issues and rerun. Inspect output paths and verify checksums when present. Local review packages are unsigned. See `testing.md` and `packaging.md`.
4. Report implemented behavior, local preview URL and stop/restart commands, checks run with results, artifact paths, and outstanding limitations. Clearly distinguish untested targets and any pending real-data validation.
