# Examples and templates

Use `--template` when creating a project. Each Vite template ships with React, TypeScript, tests and a project guide.

Use `remote-driver` for a server (API v2) or `directory-driver` for files (API v1). Both open Dory Explorer directly without a frontend project. [datasource](datasource.md)

- `event-explorer` — query events and aggregate a named view.
- `blank` — start with read-only metadata.
- `local-notes` — scan sample notes and call `countPinned`.
- `blank-datasource` — customize a local driver and its page.

Use [Log Viewer](https://github.com/dorylab/dory-apps/releases/latest) to search logs on an existing connection. [LanceDB Studio](https://github.com/dorylab/lancedb-studio) adds a data source.

```bash
npx @getdory/create-app@latest my-notes --template local-notes --yes
cd my-notes
npm run preview
```

See also · [types](types.md) · [datasource](datasource.md) · [connection](connection.md)
