# 保存領域と共有設定

個人データ、共有設定、画面の状態は分けて保存します。

`ctx.kv` はユーザー、組織、接続、アプリごとに分離されます。必要に応じて `kv.read` と `kv.write` を許可します。未設定または期限切れの場合 `get` は null を返します。`list(prefix)` と `delete(key)` で整理できます。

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

`config.read` と `config.write` は接続内の共有設定用です。編集者だけが書き込めます。`CONFLICT` の場合は再取得し、上書き前に確認します。個人 10 MiB、共有 1 MiB、各文書 256 KiB です。表示設定は `dory.storage`、秘密鍵は Dory で管理します。

関連ガイド · [api.storage](api.storage.md) · [backend.permissions](backend.permissions.md) · [backend.testing](backend.testing.md)
