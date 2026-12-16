# Dory App development

Read the matching project guide before editing. Use [English](README.md), [简体中文](README.zh.md), [日本語](README.ja.md) or [Español](README.es.md). Reply in the user's language. The project works without a global Skill.

## Plan the smallest change

- Inspect `dory.manifest.json` for the app type, views, declared permissions and driver methods. Use Dory App API v1. The SDK version is pinned in `package.json`. Read matching local docs with `npm run --silent docs -- agent --locale en --json`, substituting the user's locale. Query `api.data`, `api.driver` or `cli` by topic ID.
- Use Node.js 24+, npm, strict TypeScript, React and Vite. Keep the SDK provider in `frontend/src/main.tsx` and export a React component from `frontend/src/App.tsx` for Fast Refresh. Use only public Dory packages. Avoid Dory source imports, direct IPC and custom window messaging.
- Use `useMessages` with en, zh, ja and es including accessible names. Format numbers and dates with `useAppLocale()`. Translate local menu titles with `titleI18n`. Use the host theme variables and App UI controls. Check keyboard focus, both themes, and loading, empty and error states.

## Respect data boundaries

- Start with fixtures. Require separate explicit approval for real data, real directories, signing or publishing. Never include credentials, session tokens, personal data or secret keys in code, fixtures, logs, reports or packages.
- For `connection` apps, check actual grants in `useDoryContext()`, use scoped storage, structured queries and AbortSignal. No raw SQL, direct credentials or Node APIs in UI code. Only use an approved temporary read-only view for real data.
- For `datasource` apps, keep runtime dependencies and the driver in `driver/`. Inspect untrusted code before running it. The local driver runs with the user's operating system permissions. Only read from the CLI-selected directory. Respect cancellation and never expose local paths to the UI.

## When the app needs a backend

- Keep simple apps frontend-only. For multi-step queries, private business storage or an approved external service, read `npm run --silent docs -- backend --locale en --json` and `backend.permissions` in the user's locale. Run `npx dory-app add backend --language typescript` once if the manifest has no backend.
- Define serializable Zod input, output and optional chunk schemas in `shared/contract.ts`. Implement matching handlers in `backend/src/index.ts` and scope each method to the necessary views, permissions, driver methods and services in the manifest. Run `npm run generate`. In React, use `import type { BackendMethods } from '@dory/generated'` and `useDory<BackendMethods>()`.
- Use pure JavaScript dependencies and the request's `ctx` in handlers. Use the current connection, check `ctx.signal` during long work, and keep Node.js, native dependencies and directory access in the datasource driver. Never import handlers, drivers, service mocks or secrets in the UI.
- Mock each named operation in `fixtures/services/<service>/<operation>.json`. Real service access and sending connection data each require separate approval. Test rejection of bad input and unauthorized operations, cancellation during streaming and a backend edit during preview. Verify a rejected edit preserves the last working version.

## Verify and deliver

1. Run `npm run --silent preview -- --json` with sample data. Read the URL from the ready event and verify the rendered app and changed interaction. Keep the preview running for local handoff. If requested, start `npm run dev -- --desktop` and let the user approve the session.
2. Run `npm run typecheck`, `npm run lint`, `npm run format:check`, `npm test`, `npm run check`, `npm run build` and `npm run package`. Inspect the unsigned archives in `dist/`.
3. Report the local preview, how to reproduce it and stop it, what you tested, remaining limitations and artifact paths. Keep development URLs private.
