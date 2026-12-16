# 生成されるクライアント型

`shared/contract.ts` を編集したら `npm run generate` を実行します。`.dory/generated` にある `contract.json`、`backend.d.ts`、`api.md` とエディター用スキーマを確認します。生成ファイルを直接編集しません。

blank テンプレートの React 側で生成した型を使います。メソッド名や入力の誤りを `npm run typecheck` で検出できます。

```ts
import { useDory } from '@getdory/app-ui';
import type { BackendMethods } from '@dory/generated';

export function useGreeting() {
    const dory = useDory<BackendMethods>();
    return (greeting: string) => dory.backend.invoke('greet', { greeting });
}
```

[backend.contracts](backend.contracts.md) · [api.backend](api.backend.md) · [architecture.toolchain](architecture.toolchain.md)
