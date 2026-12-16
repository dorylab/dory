# 共享契约

为每个方法声明输入、输出及可选的流式数据块类型。

在 `blank` 模板的 `shared/contract.ts` 中定义契约。`greet` 必须与 `dory.manifest.json` 的 `backend.methods` 一致。在 `backend/src/index.ts` 中将 `contract` 和实现传给 `defineBackend`。

```ts
import { defineContract, procedure } from '@getdory/app-backend/contract';
import { z } from 'zod';

export const contract = defineContract({
    greet: procedure({
        input: z.object({ greeting: z.string().max(80) }),
        output: z.string(),
    }),
});
```

支持 JSON 基本类型、有限长度数组、对象、联合类型和 UUID。避免转换、强制类型转换、自定义校验、正则和递归引用。`npm run check` 对照清单和方法实现检查序列化契约。

相关文档 · [manifest](manifest.md) · [api.backend](api.backend.md) · [backend.streaming](backend.streaming.md)
