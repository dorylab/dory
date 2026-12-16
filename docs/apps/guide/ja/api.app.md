# app · セッション

両タイプとも `ready()` 後に `AppContext` を取得します。クライアントはページごとに一つです。例では直後に閉じますが、通常は終了時に `dispose()` を呼びます。`DoryProvider` は自動管理します。

```ts
import { createDoryApp } from '@getdory/app-sdk';

const dory = await createDoryApp();
try {
    await dory.app.ready();
    const ctx = await dory.app.getContext();
    console.log(ctx.appType, ctx.capabilities, await dory.app.getLocale());
    console.log(await dory.app.getTheme());
    const stop = dory.app.onThemeChange(theme => console.log(theme));
    stop();
} catch (error) {
    console.error(error instanceof Error ? error.message : 'SDK_ERROR');
} finally {
    dory.app.dispose();
}
```

SDK の各例は Dory のフレーム内で個別に実行します。接続失敗時はプレビューを開き直し、同じフレームの二重接続を避けます。

関連ガイド · [permissions](permissions.md) · [api.catalog](api.catalog.md)
