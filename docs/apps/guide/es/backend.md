# Tu primer backend

Ambos tipos de Dory App pueden ejecutar TypeScript bajo demanda. Empieza con la aplicación de conexión mínima y datos de ejemplo.

Usa Node.js 24 y npm. Antes de la publicación sustituye `npx @getdory/create-app@latest` por `node /path/to/kit/create.mjs`. Mantén activa la vista previa.

```bash
npx @getdory/create-app@latest my-greeting --template blank --backend --locale es --yes
cd my-greeting
npm run preview -- --locale es
```

Cambia el separador en `backend/index.ts`, llama de nuevo a `greet` y comprueba el nombre de la conexión. En un proyecto existente ejecuta `npx dory-app add backend`, revisa el contrato generado y llama al método desde `src/App.tsx`. El backend es opcional.

Más información · [backend.contracts](backend.contracts.md) · [api.backend](api.backend.md) · [backend.testing](backend.testing.md)
