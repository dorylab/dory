# views · Vistas con nombre

En conexiones `list()` requiere `schema.read`. Devuelve `name`, `config`, `id` y `version`. Los editores con `views.manage` usan `create({name, config})`, `update(view)` y `remove({id, version})`.

```ts
import { createDoryApp } from '@getdory/app-sdk';

const dory = await createDoryApp();
try {
    await dory.app.ready();
    const ctx = await dory.app.getContext();
    if (ctx.appType === 'connection' && ctx.capabilities.includes('schema.read')) {
        const views = await dory.views.list();
        console.log(views.map(({ name, version }) => ({ name, version })));
    }
} catch (error) {
    console.error(error instanceof Error ? error.message : 'SDK_ERROR');
} finally {
    dory.app.dispose();
}
```

Si hay conflicto recarga antes de editar. Eliminar borra la configuración y sus estados personales y conserva la tabla.

Más información · [api.storage](api.storage.md) · [connection](connection.md)
