# Tu aplicación de Dory

[English](README.md) · [简体中文](README.zh.md) · [日本語](README.ja.md) · Español

Usa Node.js 24 o posterior y npm. Si omitiste la instalación de dependencias, ejecuta `npm install`. Es posible que necesites internet para instalarlas por primera vez. Después podrás consultar la documentación sin conexión.

```sh
npm run docs -- quickstart --locale es
npm run preview -- --locale es
```

Deja la terminal abierta. Edita el título en español en `frontend/src/App.tsx` y guarda los cambios para ver la actualización con Fast Refresh. Cambia de idioma en la barra de herramientas del navegador. Detén la vista previa con Ctrl+C.

## Desarrolla con un agente

> Lee AGENTS.md y ejecuta la aplicación con datos de ejemplo. Implementa [la función deseada], comprueba la interacción en la vista previa y genera el paquete local. Indica la URL de la vista previa, los resultados de las pruebas y la ruta del paquete.

Puedes usar la guía del proyecto sin instalar la Skill. Para consultar la API, ejecuta `npm run docs -- api.data --locale es`. El agente puede obtener instrucciones en formato JSON con `npm run --silent docs -- agent --locale es --json`.

## Depura en Dory

En un Mac con Apple Silicon, ejecuta `npm run dev -- --desktop` y autoriza el proyecto en Dory Desktop. Consulta las solicitudes, los errores y los permisos en la barra de desarrollo. Si Dory no se abre, ejecuta `npm run doctor`. Al cambiar el manifiesto, puede que tengas que volver a autorizar el proyecto.

Consulta `type` en `dory.manifest.json`. Declara solo los permisos necesarios y comprueba los que se hayan concedido. Evita guardar credenciales en la aplicación.

- **connection** añade una herramienta a una conexión existente. Busca `timeout` en el explorador de eventos. La vista previa del navegador solo usa datos de ejemplo. Para probar con datos reales, autoriza por separado una conexión, una tabla y la asignación de campos en Desktop. Consulta la vista temporal de solo lectura con `useViewQuery()`.
- **datasource** ejecuta `driver/src/index.ts` con los permisos de tu usuario del sistema, incluso en la vista previa del navegador. Revisa el código antes de ejecutarlo. La plantilla lee `fixtures/data/notes.json`. Usa `npm run dev -- --desktop --directory /absolute/path` solo con directorios autorizados expresamente. Guarda las dependencias del controlador y el archivo de bloqueo en `driver/`. Lee los registros mediante el SDK.

## Prueba y empaqueta

Ejecuta `npm run typecheck`, `npm test`, `npm run check`, `npm run build` y `npm run package`. En `dist/` encontrarás los paquetes sin firmar para revisión y sus sumas de comprobación. Las aplicaciones de conexión generan paquetes para Desktop y las dos plataformas de Linux a la vez. Las aplicaciones de fuente de datos se empaquetan para la plataforma actual. Usa GitHub Actions para generar las versiones de macOS arm64 y Linux x64/arm64 por separado.

Asigna un editor y un ID de aplicación únicos antes de enviarla a revisión. App Center requiere revisión y firma oficiales.

## Backend opcional en TypeScript

Si el proyecto solo tiene interfaz, ejecuta una vez `npx dory-app add backend --language typescript`. Edita el contrato Zod en `shared/contract.ts`, ejecuta `npm run generate` e importa el tipo `BackendMethods` desde `@dory/generated`. Implementa los métodos en `backend/src/index.ts` y usa `ctx` para acceder al anfitrión. Usa servicios simulados en `fixtures/services/` y pide solo los permisos necesarios por método.

Ejecuta `npm run lint`, `npm run format:check` y `npm run test:ui`. Para validar la vista previa, instala el navegador una vez con `npx playwright install chromium` y ejecuta `npm run test:e2e`.
