# storage · 個人設定

ユーザー、組織、接続、アプリ、ページ別の JSON を扱います。接続アプリでは両方に `{viewId}` を指定できます。`get` はオブジェクトを返し `set` は全体を置換します。64 KiB 以内で秘密情報は含めません。

```ts
import { createDoryApp } from '@getdory/app-sdk';

const dory = await createDoryApp();
try {
    await dory.app.ready();
    const ctx = await dory.app.getContext();
    const state = await dory.storage.get();
    await dory.storage.set({ ...state, locale: ctx.locale });
} catch (error) {
    console.error(error instanceof Error ? error.message : 'SDK_ERROR');
} finally {
    dory.app.dispose();
}
```

関連ガイド · [api.views](api.views.md)
