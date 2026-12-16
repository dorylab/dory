# Runtime compatibility

Bundle TypeScript and pure JavaScript libraries for an isolated QuickJS environment.

Each call gets fresh memory. Use `ctx` for host services and persistent state. Avoid Node built-ins, global fetch, environment variables, native modules, dynamic imports and local files. Native data access belongs in an approved driver.

```bash
npm run --silent check -- --json
```

Allow 64 MiB of JS heap, 1 MiB of input, 4 MiB of output and 32 host operations. Ordinary calls time out after 30 seconds. Streams have 120 seconds and a 30-second idle limit. Page large datasets. Use Dory for scheduling requests from the UI. This runtime has no background job server.

See also · [backend.queries](backend.queries.md) · [backend.storage](backend.storage.md) · [backend.testing](backend.testing.md)
