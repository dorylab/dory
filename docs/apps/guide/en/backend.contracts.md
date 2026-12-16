# Shared contracts

Define one portable schema for each input, output and optional stream chunk.

Edit `shared/contract.ts` in the `blank` template. Keep the name `greet` aligned with `backend.methods` in `dory.manifest.json`. Pass `contract` and the handlers to `defineBackend` in `backend/src/index.ts`.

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

Use JSON primitives, bounded arrays, objects, unions and UUIDs. Avoid transforms, coercion, custom checks, regular expressions and recursive references. `npm run check` validates the serialized contract against the manifest and registered handlers.

See also · [manifest](manifest.md) · [api.backend](api.backend.md) · [backend.streaming](backend.streaming.md)
