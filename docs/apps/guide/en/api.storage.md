# storage · Personal state

Both types store a private JSON object per user, organization, connection, app and page. Connection apps may pass `{viewId}` to both methods. `get` returns the object and `set` replaces it. Keep it under 64 KiB and exclude secrets.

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

See also · [api.views](api.views.md)
