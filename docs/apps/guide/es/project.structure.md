# Estructura del proyecto

Ejecuta npm en la raíz. La interfaz React vive en `frontend/src`. Para la lógica aislada añade `backend/src/index.ts` y `shared/contract.ts`. Las fuentes de datos tienen su propio proyecto npm con entrada en `driver/src/index.ts`.

Usa `remote-driver` para un servidor (API v2) o `directory-driver` para archivos (API v1). Ambos abren Dory Explorer directamente sin un proyecto de interfaz. [datasource](datasource.md)

`dory.config.json` selecciona las herramientas y los datos de ejemplo. `dory.manifest.json` declara páginas, permisos y métodos. Excluye `.dory/` de Git. Distribuye solo los archivos necesarios para la ejecución.

```json
{
  "frontend": { "toolchain": "vite", "root": "frontend" },
  "backend": { "language": "typescript", "entry": "backend/src/index.ts", "contract": "shared/contract.ts" },
  "development": { "data": "fixtures/data", "services": "fixtures/services" }
}
```

[manifest](manifest.md) · [project.typescript](project.typescript.md) · [project.dependencies](project.dependencies.md)
