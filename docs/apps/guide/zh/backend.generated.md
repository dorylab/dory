# 生成客户端类型

修改 `shared/contract.ts` 后运行 `npm run generate`。在 `.dory/generated` 查看 `contract.json`、`backend.d.ts`、`api.md` 和编辑器校验文件。不要直接修改生成文件。

在 blank 全栈模板的 React 界面里导入生成类型。方法名或参数写错时，`npm run typecheck` 会报告错误。

```ts
import { useDory } from '@getdory/app-ui';
import type { BackendMethods } from '@dory/generated';

export function useGreeting() {
    const dory = useDory<BackendMethods>();
    return (greeting: string) => dory.backend.invoke('greet', { greeting });
}
```

[backend.contracts](backend.contracts.md) · [api.backend](api.backend.md) · [architecture.toolchain](architecture.toolchain.md)
