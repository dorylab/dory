# backend · Llamadas y flujos

Usa el SDK del cliente e importa solo el tipo del contrato compartido.

Esta página independiente llama al saludo de `blank --backend typescript`. Con DoryProvider reutiliza la conexión mediante `useDory<BackendMethods>()`.

```ts
import { createDoryApp } from '@getdory/app-sdk';
import type { BackendMethods } from '@dory/generated';

const client = await createDoryApp<BackendMethods>();
try {
    await client.app.ready();
    const context = await client.app.getContext();
    if (context.backend?.methods.includes('greet')) {
        console.log(await client.backend.invoke('greet', { greeting: 'Dory' }));
    }
} catch (error) {
    console.error(error instanceof Error ? error.message : 'BACKEND_EXECUTION');
} finally {
    client.app.dispose();
}
```

`invoke` devuelve una promesa y acepta `signal`, `timeoutMs` y `onProgress` como opciones del tercer argumento. `stream` acepta `signal` y `timeoutMs` y devuelve un iterable asíncrono. Gestiona los rechazos por cancelación o cambios de acceso.

Más información · [api.app](api.app.md) · [backend.contracts](backend.contracts.md) · [backend.streaming](backend.streaming.md)
