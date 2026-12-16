# catalog · 元数据

数据源通过 `catalog.list` 获取表名，`schema.read` 获取字段。已有连接的读者可查看已配置视图的表结构。结果可以为空数组。

```ts
import { createDoryApp } from '@getdory/app-sdk';

const dory = await createDoryApp();
try {
    await dory.app.ready();
    const ctx = await dory.app.getContext();
    if (ctx.appType === 'datasource') {
        const [name] = await dory.catalog.listTables();
        if (name) console.log(await dory.catalog.describeTable(name));
    } else {
        const [view] = await dory.views.list();
        if (view) console.log(await dory.catalog.describeTable(view.config.source));
    }
} catch (error) {
    console.error(error instanceof Error ? error.message : 'SDK_ERROR');
} finally {
    dory.app.dispose();
}
```

有 `views.manage` 的编辑者可调用 `listDatabases()` 和 `listTables({database, schema})`。`preview({database, schema, table})` 返回样例记录，还需要 `data.read`。

相关文档 · [api.data](api.data.md) · [api.views](api.views.md)
