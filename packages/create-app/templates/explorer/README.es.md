# Controlador de Dory Explorer

[English](README.md) · [简体中文](README.zh.md) · [日本語](README.ja.md) · Español

Usa Node.js 24+ y Dory 0.44.0+. Si omitiste la instalación, ejecuta `npm install`. Usa `npm run preview -- --locale es` para ver la muestra en modo de solo lectura o `npm run dev` para abrir Explorer en una versión compatible de Dory Desktop. Pulsa Ctrl+C para salir. Consulta la guía local con `npm run docs -- api.driver --locale es`.

## Sustituir el ejemplo

Comprueba el campo `apiVersion` en `dory.manifest.json`.

- **API v2** usa la URL base HTTP de `endpoint`. El ejemplo lee un arreglo JSON con `GET /items` y envía un objeto JSON a `POST /items`. El servidor responde con 201 al crear y 409 si el ID ya existe. La vista previa usa memoria y las pruebas inician un servidor local temporal.
- **API v1** usa un directorio dedicado con un archivo JSON por registro. Por ejemplo, `apple.json` contiene `{"id":"apple","name":"Apple"}`. La vista previa lee `fixtures/data/` y las pruebas usan una copia temporal.

Sustituye el cliente de `driver/src/index.ts` y las operaciones de `driver/src/items.ts`. Instala dependencias con `npm install --prefix driver <client>`. Declara los campos de conexión y las capacidades en el manifiesto. Mantén la paginación, la validación y la cancelación. Dory ofrece la interfaz de conexión, Explorer y la aprobación y verificación de escrituras en Work. El empaquetado genera una entrada HTML sin scripts por compatibilidad.

En una conexión de prueba, consulta `items` en Work y solicita insertar el ID `orange` con el nombre `Orange`. Revisa la tarjeta, aprueba la solicitud y consulta el mismo ID para verificar el resultado.

## Verificar y publicar

```sh
npm run typecheck && npm run lint && npm run format:check
npm test && npm run check && npm run build && npm run package
```

Revisa `dist/` y guarda ambos archivos de bloqueo en Git. Sustituye el ID `local.*` y el editor `local` en `dory.manifest.json` y define un `driver.id` único. Usa la misma versión en `package.json` y añade una descripción de 1 a 1000 caracteres. En GitHub ejecuta **Verify and package** desde `main` con **publish** activado. Se generan paquetes y pruebas de procedencia para tres destinos. Envía el manifiesto y el JSON de registro de la primera publicación a App Center para su revisión. Las actualizaciones compatibles se firman y publican automáticamente. Los cambios de permisos u origen requieren otra revisión. Mantén las claves privadas fuera del plugin.
