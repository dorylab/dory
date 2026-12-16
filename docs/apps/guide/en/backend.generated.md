# Generated client types

Run `npm run generate` after editing `shared/contract.ts`. Under `.dory/generated` inspect `contract.json`, `backend.d.ts` and `api.md`. Editor schemas are generated there too. Never edit the generated output.

Use the generated type alias in the React frontend of the blank backend template. Unknown names or incorrect input now fail `npm run typecheck`.

```ts
import { useDory } from '@getdory/app-ui';
import type { BackendMethods } from '@dory/generated';

export function useGreeting() {
    const dory = useDory<BackendMethods>();
    return (greeting: string) => dory.backend.invoke('greet', { greeting });
}
```

[backend.contracts](backend.contracts.md) · [api.backend](api.backend.md) · [architecture.toolchain](architecture.toolchain.md)
