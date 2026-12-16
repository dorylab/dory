# workspace · 导航

仅在用户操作时导航。数据源可打开清单声明的 Explorer。连接用户拥有 `workspace.openSqlConsole` 和 SQL 权限时可打开生成的草稿，不自动执行。两者都返回 `Promise<void>`。

```ts
import { createDoryApp } from '@getdory/app-sdk';

const dory = await createDoryApp();
try {
    await dory.app.ready();
    const ctx = await dory.app.getContext();
    const button = document.createElement('button');
    button.textContent = ctx.appType === 'connection' ? 'SQL Console' : 'Explorer';
    document.body.append(button);
    await new Promise<void>(resolve => button.addEventListener('click', () => resolve(), { once: true }));
    button.remove();
    if (ctx.appType === 'connection' && ctx.capabilities.includes('workspace.openSqlConsole')) {
        const [view] = await dory.views.list();
        const to = Date.now();
        if (view) {
            await dory.workspace.openSqlConsole({ viewId: view.id, from: to - 900000, to });
        }
    } else if (ctx.appType === 'datasource' && ctx.workspaceMode === 'composed') {
        const [table] = await dory.catalog.listTables();
        if (table) await dory.workspace.openView({ view: 'dory.explorer', params: { table } });
    }
} catch (error) {
    console.error(error instanceof Error ? error.message : 'SDK_ERROR');
} finally {
    dory.app.dispose();
}
```

相关文档 · [api.data](api.data.md) · [permissions](permissions.md)
