# Distribución de aplicaciones completas

Distribuye la interfaz, el backend opcional y el controlador nativo opcional en un paquete versionado.

Fija las dependencias y guarda el archivo de bloqueo. Ejecuta los comandos en la raíz y compara las sumas y entradas del catálogo para cada plataforma.

```bash
npm run build
npm run --silent package -- --target all --json
```

Solo `frontend/out` es público. Verifica `backend/index.js` y `backend/contract.json` en el paquete. Las extensiones se compilan para ambos destinos a la vez. Compila los controladores por separado en macOS arm64 y Linux x64 o arm64. App Center requiere un catálogo revisado y firmado y un host compatible. Guarda las claves de firma fuera de la aplicación.

Más información · [packaging](packaging.md) · [publishing](publishing.md) · [backend.permissions](backend.permissions.md)
