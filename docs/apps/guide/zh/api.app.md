# app · 会话

两类应用都先调用 `ready()` 再读取 `AppContext`。一个页面使用一个客户端。下方单次示例执行后关闭，实际页面卸载时再调用 `dispose()`。使用 `DoryProvider` 可自动完成。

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

每个 SDK 示例应在 Dory 页面内单独运行。握手失败时重新打开预览，避免重复握手。

相关文档 · [permissions](permissions.md) · [api.catalog](api.catalog.md)
