# クエリとドライバー

各ハンドラーはコンテキスト経由で現在の接続を使います。

接続アプリでは `schema.read` と `data.aggregate` を宣言し、名前付きビューのミリ秒区間で終了時刻を除いて集計します。`ctx.data.query` には `data.read` が必要です。

```ts
import type { BackendContext } from '@getdory/app-backend';

export async function countRecent(ctx: BackendContext) {
    const [view] = await ctx.views.list();
    if (!view) return null;
    const to = Date.now();
    const { buckets } = await ctx.data.aggregate({
        kind: 'histogram', viewId: view.id, from: to - 900000, to,
    });
    return buckets.reduce((sum, b) => sum + b.count, 0);
}
```

データソースでは `ctx.catalog.listTables()`、`ctx.data.scan` と `nextOffset` を使います。`countPinned` などは `driver.methods` と各メソッドの `driverMethods` の両方で許可します。ネイティブ依存とディレクトリ操作は `driver/` に限定します。

関連ガイド · [api.data](api.data.md) · [api.driver](api.driver.md) · [backend.permissions](backend.permissions.md)
