# Almacenamiento y configuración

Separa los datos personales, la configuración compartida y el estado de la interfaz.

`ctx.kv` se aísla por usuario, organización, conexión y aplicación. Pide `kv.read` o `kv.write` según haga falta. `get` devuelve null si la clave falta o caducó. Usa `list(prefix)` y `delete(key)` para limpiar.

```ts
import type { BackendContext } from '@getdory/app-backend';

export async function remember(ctx: BackendContext, id: string) {
    await ctx.kv.set('recent', id, { ttlMs: 3600000 });
    return ctx.kv.get<string>('recent');
}

export async function saveLimit(ctx: BackendContext, limit: number) {
    const current = await ctx.config.get('limit');
    return ctx.config.set('limit', limit, { expectedVersion: current.version });
}
```

`config.read` y `config.write` se aplican a la conexión. Solo los editores pueden escribir. Tras `CONFLICT` vuelve a leer y confirma antes de sobrescribir. Límites de 10 MiB por usuario, 1 MiB compartido y 256 KiB por documento. Usa `dory.storage` para preferencias visuales y Dory para las claves.

Más información · [api.storage](api.storage.md) · [backend.permissions](backend.permissions.md) · [backend.testing](backend.testing.md)
