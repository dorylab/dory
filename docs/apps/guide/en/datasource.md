# Data source apps

Start with `local-notes`. Edit `driver/src/index.ts` and declare `driver/index.cjs` as the bundled entry. Return `protocolVersion: 1`, capabilities and methods from `hello`. Implement `test`, `open`, `capabilities`, reads and `close` per connection.

The CLI runs trusted driver code with your OS permissions, even for browser previews. A directory argument does not sandbox the process. Use fixtures. Only after approval use `npm run dev -- --desktop --directory /path/to/test-copy`.

See also · [api.driver](api.driver.md) · [api.catalog](api.catalog.md) · [api.data](api.data.md)
