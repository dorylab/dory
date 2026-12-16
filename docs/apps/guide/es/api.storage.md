# storage · Estado personal

Ambos tipos guardan JSON por usuario, organización, conexión, aplicación y página. Las conexiones admiten `{viewId}` en ambos métodos. `get` devuelve el objeto y `set` lo sustituye. Máximo 64 KiB sin secretos.

```ts
import { createDoryApp } from '@getdory/app-sdk';

const dory = await createDoryApp();
try {
    await dory.app.ready();
    const ctx = await dory.app.getContext();
    const state = await dory.storage.get();
    await dory.storage.set({ ...state, locale: ctx.locale });
} catch (error) {
    console.error(error instanceof Error ? error.message : 'SDK_ERROR');
} finally {
    dory.app.dispose();
}
```

Más información · [api.views](api.views.md)
