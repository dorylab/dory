# ストリーミングとキャンセル

chunk を宣言すると断片を送信できます。最後の戻り値は output に従います。

非同期ジェネレーターを使います。`ctx.progress` の完了を待ちます。既定は 0 から 1 で、独自スキーマも指定できます。この例ではイベントテンプレートのサービスに件数と言語だけを送ります。

```ts
import type { BackendContext } from '@getdory/app-backend';

export async function* summarize(ctx: BackendContext, bins: number[]) {
    await ctx.progress(0.5);
    const body = { bins, locale: ctx.app.locale };
    for await (const text of ctx.http.stream('model', 'generate', { body })) {
        ctx.signal.throwIfAborted();
        yield text;
    }
    await ctx.progress(1);
    return bins.reduce((sum, n) => sum + n, 0);
}
```

`for await` で `dory.backend.stream` を読み、`progress`、`chunk`、`result` を順番に処理します。`AbortSignal` を渡し、移動や入力変更時に `abort()` を呼びます。ループ終了でも処理は取り消されます。各断片は 64 KiB、合計は 4 MiB までです。

関連ガイド · [api.backend](api.backend.md) · [backend.services](backend.services.md) · [backend.runtime](backend.runtime.md)
