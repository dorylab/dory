# Project structure

Run npm commands at the project root. `frontend/src` owns the React UI. Add `backend/src/index.ts` and `shared/contract.ts` for isolated logic. Data sources also have `driver/src/index.ts` with its own npm project.

Use `remote-driver` for a server (API v2) or `directory-driver` for files (API v1). Both open Dory Explorer directly without a frontend project. [datasource](datasource.md)

`dory.config.json` selects the local toolchain and fixtures. `dory.manifest.json` declares pages, permissions and methods. Keep `.dory/` untracked. Only reviewed application artifacts enter the archive.

```json
{
  "frontend": { "toolchain": "vite", "root": "frontend" },
  "backend": { "language": "typescript", "entry": "backend/src/index.ts", "contract": "shared/contract.ts" },
  "development": { "data": "fixtures/data", "services": "fixtures/services" }
}
```

[manifest](manifest.md) · [project.typescript](project.typescript.md) · [project.dependencies](project.dependencies.md)
