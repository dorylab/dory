# Ejemplos y plantillas

Selecciona `--template` al crear el proyecto. Cada plantilla de Vite incluye React, TypeScript, pruebas y una guía.

Usa `remote-driver` para un servidor (API v2) o `directory-driver` para archivos (API v1). Ambos abren Dory Explorer directamente sin un proyecto de interfaz. [datasource](datasource.md)

- `event-explorer` — consulta eventos y agrega una vista.
- `blank` — empieza con metadatos de solo lectura.
- `local-notes` — recorre notas e invoca `countPinned`.
- `blank-datasource` — personaliza un controlador y su página.

Usa [Log Viewer](https://github.com/dorylab/dory-apps/releases/latest) para buscar registros en una conexión existente. [LanceDB Studio](https://github.com/dorylab/lancedb-studio) añade una fuente de datos.

```bash
npx @getdory/create-app@latest my-notes --template local-notes --yes
cd my-notes
npm run preview
```

Más información · [types](types.md) · [datasource](datasource.md) · [connection](connection.md)
