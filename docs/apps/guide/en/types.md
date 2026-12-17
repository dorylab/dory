# App types

Choose `connection` for a page on an existing ClickHouse, Doris, DuckDB or StarRocks connection. Dory owns the connection. log-viewer uses this model.

Choose `datasource` for a new connection form, driver and workspace, as in LanceDB Studio. Start from `local-notes`. Changing the app ID separates stored state.

See also · [connection](connection.md) · [datasource](datasource.md) · [permissions](permissions.md)

Both types can add an isolated TypeScript backend with `--backend typescript`. log-viewer and LanceDB Studio use Vite and share contracts between UI and backend. [backend](backend.md)
