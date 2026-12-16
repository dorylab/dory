# catalog · メタデータ

データソースは `catalog.list` でテーブル名、`schema.read` で列を取得します。接続の閲覧者は設定済みビューの列を参照できます。空配列も有効です。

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

`views.manage` の編集者は `listDatabases()` と `listTables({database, schema})` を使用できます。例を返す `preview({database, schema, table})` には `data.read` も必要です。

関連ガイド · [api.data](api.data.md) · [api.views](api.views.md)
