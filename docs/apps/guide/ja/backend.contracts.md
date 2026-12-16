# 共有コントラクト

入力、出力、必要な場合はストリームの断片に共通のスキーマを定義します。

`blank` の `shared/contract.ts` を編集します。`greet` を `dory.manifest.json` の `backend.methods` と一致させ、`backend/src/index.ts` の `defineBackend` に `contract` と実装を渡します。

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

JSON の基本型、長さを制限した配列、オブジェクト、共用型、UUID を使えます。変換、独自検証、正規表現、再帰参照は避けます。`npm run check` でシリアライズした契約と宣言、実装を照合します。

関連ガイド · [manifest](manifest.md) · [api.backend](api.backend.md) · [backend.streaming](backend.streaming.md)
