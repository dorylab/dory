# views · 命名视图

连接应用通过 `schema.read` 调用 `list()`，结果包含 `name`、`config`、`id` 和 `version`。有 `views.manage` 的编辑者可用 `create({name, config})`、`update(view)` 和 `remove({id, version})`。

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

版本冲突时重新加载后再编辑。删除会移除共享配置和关联个人状态，保留原表。

相关文档 · [api.storage](api.storage.md) · [connection](connection.md)
