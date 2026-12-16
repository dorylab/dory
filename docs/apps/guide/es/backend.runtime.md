# Compatibilidad del entorno

Empaqueta TypeScript y bibliotecas JavaScript puras para ejecutarlas en QuickJS aislado.

Cada llamada usa memoria nueva. Accede a los servicios y al estado persistente con `ctx`. Evita módulos de Node, fetch global, variables de entorno, código nativo, importaciones dinámicas y archivos locales. El acceso nativo corresponde al controlador aprobado.

```bash
npm run --silent check -- --json
```

Límites de 64 MiB de memoria JS, 1 MiB de entrada, 4 MiB de salida y 32 operaciones. Una llamada dura hasta 30 segundos. Un flujo dura hasta 120 segundos con 30 de inactividad. Pagina los datos y llama desde la interfaz bajo demanda. No hay procesos permanentes.

Más información · [backend.queries](backend.queries.md) · [backend.storage](backend.storage.md) · [backend.testing](backend.testing.md)
