# Contratos compartidos

Define un esquema portátil para la entrada, la salida y los fragmentos opcionales de cada método.

Edita `shared/contract.ts` en la plantilla `blank`. Haz coincidir `greet` con `backend.methods` en `dory.manifest.json`. Pasa `contract` y las funciones a `defineBackend` en `backend/src/index.ts`.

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

Usa primitivas JSON, listas acotadas, objetos, uniones y UUID. Evita transformaciones, coerción, validación personalizada, expresiones regulares y referencias recursivas. `npm run check` contrasta el contrato serializado con el manifiesto y los métodos.

Más información · [manifest](manifest.md) · [api.backend](api.backend.md) · [backend.streaming](backend.streaming.md)
