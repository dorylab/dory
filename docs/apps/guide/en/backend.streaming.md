# Streaming and cancellation

Add a chunk schema to make a method stream. Its final return value still matches output.

Use an async generator. Await `ctx.progress` with a value between 0 and 1, or declare a custom progress schema. This helper sends only counts and the language to the event template’s service.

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

Consume `dory.backend.stream` with `for await`. Handle `progress`, `chunk` and `result` in order. Pass an `AbortSignal` and call `abort()` on navigation or new input. Breaking the loop also cancels pending work. A chunk may contain 64 KiB. The combined response is limited to 4 MiB.

See also · [api.backend](api.backend.md) · [backend.services](backend.services.md) · [backend.runtime](backend.runtime.md)
