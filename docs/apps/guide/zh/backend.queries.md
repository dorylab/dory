# 查询与驱动

每次调用都通过后端上下文访问当前连接。

连接应用使用此函数需要声明 `schema.read` 和 `data.aggregate`。先获取授权视图，再统计左闭右开毫秒区间的事件数。`ctx.data.query` 需要 `data.read`。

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

数据源应用使用 `ctx.catalog.listTables()`、`ctx.data.scan` 和 `nextOffset`。在 `driver.methods` 与后端方法的 `driverMethods` 中同时声明 `countPinned` 等自定义方法。原生依赖和目录访问留在 `driver/`。

相关文档 · [api.data](api.data.md) · [api.driver](api.driver.md) · [backend.permissions](backend.permissions.md)
