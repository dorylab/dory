# app · Sesión

En ambos tipos llama a `ready()` antes de leer `AppContext`. Usa un cliente por página. El ejemplo lo cierra al terminar. En una página activa usa `dispose()` al desmontar. `DoryProvider` lo gestiona.

```ts
import { createDoryApp } from '@getdory/app-sdk';

const dory = await createDoryApp();
try {
    await dory.app.ready();
    const ctx = await dory.app.getContext();
    console.log(ctx.appType, ctx.capabilities, await dory.app.getLocale());
    console.log(await dory.app.getTheme());
    const stop = dory.app.onThemeChange(theme => console.log(theme));
    stop();
} catch (error) {
    console.error(error instanceof Error ? error.message : 'SDK_ERROR');
} finally {
    dory.app.dispose();
}
```

Ejecuta cada ejemplo por separado en un marco de Dory. Si falla la conexión, vuelve a abrir la vista previa. Evita dos conexiones en el mismo marco.

Más información · [permissions](permissions.md) · [api.catalog](api.catalog.md)
