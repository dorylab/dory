# app · Session

Both app types call `ready()` before reading `AppContext`. A page owns one client. This one-shot example closes it after use. In a live page call `dispose()` on teardown. `DoryProvider` does this for you.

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

Run each SDK example on its own inside a Dory frame. If pairing fails, reopen the preview. Avoid a second handshake in the same frame.

See also · [permissions](permissions.md) · [api.catalog](api.catalog.md)
