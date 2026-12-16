# Storage and configuration

Keep personal data, shared configuration and UI state separate.

`ctx.kv` is private to a user, organization, connection and app. Grant `kv.read` or `kv.write` as needed. `get` returns null for missing or expired keys. Use `list(prefix)` and `delete(key)` for cleanup.

```ts
import type { BackendContext } from '@getdory/app-backend';

export async function remember(ctx: BackendContext, id: string) {
    await ctx.kv.set('recent', id, { ttlMs: 3600000 });
    return ctx.kv.get<string>('recent');
}

export async function saveLimit(ctx: BackendContext, limit: number) {
    const current = await ctx.config.get('limit');
    return ctx.config.set('limit', limit, { expectedVersion: current.version });
}
```

Shared `config.read` and `config.write` apply to this connection. Only editors can write. Reload after `CONFLICT` and confirm before overwriting. Limits are 10 MiB personal, 1 MiB shared and 256 KiB per document. Keep display preferences in `dory.storage` and secrets in Dory.

See also · [api.storage](api.storage.md) · [backend.permissions](backend.permissions.md) · [backend.testing](backend.testing.md)
