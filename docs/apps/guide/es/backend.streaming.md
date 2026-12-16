# Streaming y cancelación

Declara el esquema de chunk para transmitir fragmentos. El valor final sigue el esquema de output.

Usa un generador asíncrono y espera a `ctx.progress`. El progreso admite valores de 0 a 1 por defecto o un esquema propio. Este ejemplo solo envía recuentos e idioma al servicio de la plantilla.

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

Lee `dory.backend.stream` con `for await` y procesa `progress`, `chunk` y `result` en orden. Pasa `AbortSignal` y llama a `abort()` al navegar o cambiar los datos. Salir del bucle también cancela el trabajo. Cada fragmento admite 64 KiB y el total 4 MiB.

Más información · [api.backend](api.backend.md) · [backend.services](backend.services.md) · [backend.runtime](backend.runtime.md)
