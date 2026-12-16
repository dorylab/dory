# Entornos de TypeScript

Usa `npm run typecheck` para comprobar todos los destinos, incluidas herramientas y pruebas. La raíz solo enumera referencias. Ejecutar únicamente `tsc --noEmit` puede omitir errores.

Solo la interfaz usa tipos DOM. Configura `shared` y `backend` con ES2022 y `types: []`. Usa `ctx.signal` para cancelar y `ctx.http` para servicios registrados. Los errores de `fetch`, `process` y `node:fs` indican límites del entorno. Reserva Node para el controlador y las herramientas.

[project.structure](project.structure.md) · [backend.runtime](backend.runtime.md) · [backend.generated](backend.generated.md)
