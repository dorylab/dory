# views · 名前付きビュー

接続アプリの `list()` には `schema.read` が必要です。結果は `name`、`config`、`id`、`version` を含みます。`views.manage` の編集者は `create({name, config})`、`update(view)`、`remove({id, version})` を使えます。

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

競合時は再読込します。削除すると設定と個人状態が消え、元のテーブルは残ります。

関連ガイド · [api.storage](api.storage.md) · [connection](connection.md)
