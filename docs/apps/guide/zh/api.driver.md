# driver · 自定义方法

仅数据源使用 `invoke`。Local Notes 的 `countPinned` 返回数字。方法需同时在清单、握手和会话中声明。未授权时隐藏操作。返回结构不稳定时做运行时校验。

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

相关文档 · [datasource](datasource.md) · [permissions](permissions.md)
