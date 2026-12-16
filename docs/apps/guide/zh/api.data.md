# data · 查询与分页

连接应用使用毫秒时间和左闭右开区间 `[from, to)`。`query` 与 `explainQuery` 需要 `data.read`，`aggregate` 需要 `data.aggregate` 并返回 `buckets` 或高频 `values`。数据源使用 `data.scan`。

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

`hasMore` 为真时将 `nextCursor` 传给 `cursor`，或将 `nextOffset` 传给 `offset`。单页上限 200 行或 4 MiB。含点的键写为 `["attributes","http.route"]`。使用 `{signal}` 取消旧请求。

相关文档 · [connection](connection.md) · [datasource](datasource.md) · [api.catalog](api.catalog.md)
