# 流式输出与取消

声明 chunk 类型后，方法可分块返回数据。最终返回值仍需满足 output 类型。

使用异步生成器。等待 `ctx.progress` 完成，默认范围 0 到 1，也可以声明自定义进度类型。以下函数只向事件模板的服务发送计数和语言。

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

用 `for await` 消费 `dory.backend.stream`，依次处理 `progress`、`chunk`、`result`。传入 `AbortSignal`，切页或重新查询时调用 `abort()`。中断循环也会取消未完成操作。每块最多 64 KiB，累计输出不超过 4 MiB。

相关文档 · [api.backend](api.backend.md) · [backend.services](backend.services.md) · [backend.runtime](backend.runtime.md)
