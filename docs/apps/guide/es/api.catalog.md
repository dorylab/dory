# catalog · Metadatos

Una fuente usa `catalog.list` para nombres y `schema.read` para columnas. En conexiones existentes se describe el origen de una vista configurada. Un resultado vacío es válido.

```ts
import { createDoryApp } from '@getdory/app-sdk';

const dory = await createDoryApp();
try {
    await dory.app.ready();
    const ctx = await dory.app.getContext();
    if (ctx.appType === 'datasource') {
        const [name] = await dory.catalog.listTables();
        if (name) console.log(await dory.catalog.describeTable(name));
    } else {
        const [view] = await dory.views.list();
        if (view) console.log(await dory.catalog.describeTable(view.config.source));
    }
} catch (error) {
    console.error(error instanceof Error ? error.message : 'SDK_ERROR');
} finally {
    dory.app.dispose();
}
```

Con `views.manage` los editores usan `listDatabases()` y `listTables({database, schema})`. `preview({database, schema, table})` devuelve registros y requiere también `data.read`.

Más información · [api.data](api.data.md) · [api.views](api.views.md)
