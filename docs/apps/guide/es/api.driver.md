# driver · Métodos propios

Solo las fuentes exponen `invoke`. `countPinned` de Local Notes devuelve un número. Comprueba manifiesto, negociación y sesión. Oculta lo no disponible y valida respuestas variables.

```ts
import { createDoryApp } from '@getdory/app-sdk';

const dory = await createDoryApp();
try {
    await dory.app.ready();
    const ctx = await dory.app.getContext();
    if (ctx.appType === 'datasource' && ctx.methods.includes('countPinned')) {
        const count = await dory.driver.invoke<number>('countPinned', {});
        console.log(count);
    }
} catch (error) {
    console.error(error instanceof Error ? error.message : 'SDK_ERROR');
} finally {
    dory.app.dispose();
}
```

Más información · [datasource](datasource.md) · [permissions](permissions.md)
