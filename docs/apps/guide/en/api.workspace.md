# workspace · Navigation

Run navigation only on a user action. A data source can open a declared Explorer page. A connection with `workspace.openSqlConsole` and SQL access opens a generated draft without executing it. Both promises resolve to `void`.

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

See also · [api.data](api.data.md) · [permissions](permissions.md)
