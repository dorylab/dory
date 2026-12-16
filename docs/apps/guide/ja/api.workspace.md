# workspace · ナビゲーション

ユーザー操作でのみ移動します。データソースは宣言済み Explorer を開けます。接続では `workspace.openSqlConsole` と SQL 権限で下書きを開き、実行はしません。両方とも `Promise<void>` を返します。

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

関連ガイド · [api.data](api.data.md) · [permissions](permissions.md)
