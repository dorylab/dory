# data · Queries and scans

Connection apps use milliseconds and a half-open range `[from, to)`. `query` and `explainQuery` need `data.read`. `aggregate` needs `data.aggregate` and returns `buckets` or top `values`. For data sources request `data.scan`.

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

Use `nextCursor` as `cursor` or `nextOffset` as `offset` while `hasMore`. Limit pages to 200 rows or 4 MiB. Preserve dotted keys as `["attributes","http.route"]`. Cancel stale requests via `{signal}`.

See also · [connection](connection.md) · [datasource](datasource.md) · [api.catalog](api.catalog.md)
