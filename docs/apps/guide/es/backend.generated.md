# Tipos de cliente generados

Tras editar `shared/contract.ts` ejecuta `npm run generate`. En `.dory/generated` revisa `contract.json`, `backend.d.ts`, `api.md` y los esquemas del editor. Evita editar los archivos generados.

Importa el tipo generado en la interfaz React de la plantilla blank con backend. `npm run typecheck` detectará métodos o entradas incorrectos.

```ts
import { useDory } from '@getdory/app-ui';
import type { BackendMethods } from '@dory/generated';

export function useGreeting() {
    const dory = useDory<BackendMethods>();
    return (greeting: string) => dory.backend.invoke('greet', { greeting });
}
```

[backend.contracts](backend.contracts.md) · [api.backend](api.backend.md) · [architecture.toolchain](architecture.toolchain.md)
