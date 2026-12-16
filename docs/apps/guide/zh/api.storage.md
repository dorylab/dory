# storage · 个人状态

两类应用均按用户、组织、连接、应用和页面保存个人 JSON。连接应用可在两个方法中传入 `{viewId}`。`get` 返回对象，`set` 替换整个对象。控制在 64 KiB 以内，不保存密钥。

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

相关文档 · [api.views](api.views.md)
