# driver · Custom methods

Only data sources expose `invoke`. In Local Notes, `countPinned` returns a number. Match the manifest, handshake and session methods. Hide missing actions. Validate the result at runtime when its shape may vary.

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

See also · [datasource](datasource.md) · [permissions](permissions.md)
