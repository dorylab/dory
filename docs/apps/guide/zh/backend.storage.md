# 存储与共享配置

分别保存个人业务数据、共享配置和界面状态。

`ctx.kv` 按用户、组织、连接和应用隔离。按需申请 `kv.read`、`kv.write`。缺失或过期的键由 `get` 返回 null。使用 `list(prefix)` 和 `delete(key)` 清理数据。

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

`config.read`、`config.write` 作用于当前连接的共享配置，仅编辑者能修改。遇到 `CONFLICT` 时先刷新，确认后再覆盖。个人 10 MiB、共享 1 MiB、单文档 256 KiB。界面偏好使用 `dory.storage`，密钥交给 Dory。

相关文档 · [api.storage](api.storage.md) · [backend.permissions](backend.permissions.md) · [backend.testing](backend.testing.md)
