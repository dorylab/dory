# TypeScript environments

Use `npm run typecheck` to check the targets that exist, including tooling and tests. The root configuration lists references. Checking an empty root with `tsc --noEmit` alone misses errors.

Only frontend code can use DOM types. Keep `shared` and `backend` on ES2022 with `types: []`. Use `ctx.signal` for cancellation and `ctx.http` for named services. An error on `fetch`, `process` or `node:fs` indicates an environment boundary. Keep Node dependencies in drivers or tooling.

[project.structure](project.structure.md) · [backend.runtime](backend.runtime.md) · [backend.generated](backend.generated.md)
