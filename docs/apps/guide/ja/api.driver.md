# driver · 独自メソッド

`invoke` はデータソース専用です。Local Notes の `countPinned` は数値を返します。宣言、接続、セッションで一致する操作のみ表示します。結果の形が変わる場合は実行時に検証します。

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

関連ガイド · [datasource](datasource.md) · [permissions](permissions.md)
