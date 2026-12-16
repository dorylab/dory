# data · Consultas y lectura

Las conexiones usan milisegundos e intervalos `[from, to)`. `query` y `explainQuery` requieren `data.read`. `aggregate` exige `data.aggregate` y devuelve `buckets` o `values`. Para fuentes usa `data.scan`.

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

Con `hasMore`, pasa `nextCursor` como `cursor` o `nextOffset` como `offset`. Máximo 200 filas o 4 MiB. Conserva claves con puntos como `["attributes","http.route"]`. Cancela con `{signal}`.

Más información · [connection](connection.md) · [datasource](datasource.md) · [api.catalog](api.catalog.md)
