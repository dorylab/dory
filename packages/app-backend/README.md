# @getdory/app-backend

<!-- app-docs -->
[English](https://getdory.dev/docs/apps/backend) · [简体中文](https://getdory.dev/zh/docs/apps/backend) · [日本語](https://getdory.dev/ja/docs/apps/backend) · [Español](https://getdory.dev/es/docs/apps/backend)
<!-- /app-docs -->

Define typed, isolated handlers for connection and data source apps. Use `defineContract` and `procedure` with Zod 4 and export `defineBackend(contract, handlers)` as the default backend entry. Only declared operations are available through the host-provided context.

Keep Zod schemas in `shared/contract.ts` and handlers in `backend/src/index.ts`. Run `npm run generate` to inspect `.dory/generated/contract.json`, `backend.d.ts` and `api.md`. Use `@getdory/app-kit/testing` for isolated tests. Browser APIs and Node built-ins are unavailable in the execution environment.
