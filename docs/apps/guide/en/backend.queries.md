# Queries and drivers

Each handler gets access to the current connection through its context.

On a connection app, declare `schema.read` and `data.aggregate` for this helper. Resolve a named view, then count events in a half-open millisecond range. `ctx.data.query` requires `data.read`.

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

For a data source, use `ctx.catalog.listTables()`, `ctx.data.scan` and `nextOffset`. List each allowed method such as `countPinned` in both `driver.methods` and the handler’s `driverMethods`. Keep the driver’s native dependencies and directory access in `driver/`.

See also · [api.data](api.data.md) · [api.driver](api.driver.md) · [backend.permissions](backend.permissions.md)
