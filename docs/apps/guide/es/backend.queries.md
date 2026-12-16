# Consultas y controladores

Cada función accede a la conexión actual a través de su contexto.

En una aplicación de conexión declara `schema.read` y `data.aggregate`. Busca una vista con nombre y cuenta los eventos en milisegundos, excluyendo el extremo final. `ctx.data.query` requiere `data.read`.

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

Para una fuente de datos usa `ctx.catalog.listTables()`, `ctx.data.scan` y `nextOffset`. Declara funciones como `countPinned` en `driver.methods` y en `driverMethods` del método. Conserva el acceso al directorio y las dependencias nativas en `driver/`.

Más información · [api.data](api.data.md) · [api.driver](api.driver.md) · [backend.permissions](backend.permissions.md)
