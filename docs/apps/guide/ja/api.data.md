# data · 検索とスキャン

接続アプリはミリ秒の `[from, to)` を使います。`query` と `explainQuery` に `data.read`、`aggregate` に `data.aggregate` が必要です。集計は `buckets` または `values` を返します。データソースには `data.scan` を使います。

```ts
import { createDoryApp } from '@getdory/app-sdk';

const dory = await createDoryApp();
try {
    await dory.app.ready();
    const ctx = await dory.app.getContext();
    if (ctx.appType === 'connection') {
        const [view] = await dory.views.list();
        if (view && ctx.capabilities.includes('data.read')) {
            const to = Date.now();
            const q = { viewId: view.id, from: to - 900000, to };
            const page = await dory.data.query(q, { timeoutMs: 30000 });
            console.log(page.rows.length, page.hasMore);
            if (ctx.capabilities.includes('data.aggregate')) {
                console.log(await dory.data.aggregate({ ...q, kind: 'histogram' }));
            }
        }
    } else if (ctx.capabilities.includes('data.scan')) {
        const [table] = await dory.catalog.listTables();
        if (table) console.log((await dory.data.scan({ table, limit: 50 })).nextOffset);
    }
} catch (error) {
    console.error(error instanceof Error ? error.message : 'SDK_ERROR');
} finally {
    dory.app.dispose();
}
```

`hasMore` が真なら `nextCursor` を `cursor`、`nextOffset` を `offset` に渡します。上限は 200 行または 4 MiB。ドットを含むキーは `["attributes","http.route"]` とし、`{signal}` で中断します。

関連ガイド · [connection](connection.md) · [datasource](datasource.md) · [api.catalog](api.catalog.md)
