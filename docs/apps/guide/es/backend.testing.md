# Depuración y pruebas

Prueba ambos lados del contrato con datos de ejemplo antes de conectar una base de datos real.

En una terminal inicia `npm run preview`. Modifica un título de React y una función por separado. Comprueba que la siguiente petición usa el cambio y que un fallo de compilación conserva la versión anterior. Ejecuta estas pruebas en otra terminal.

```bash
npm test
npm run typecheck
npm run --silent check -- --json
```

Compila la aplicación de prueba con `compileBackend` de `@getdory/app-kit/testing.mjs` y ejecuta `runBackend` con operaciones simuladas. Prueba permisos denegados, entradas erróneas, cancelación y fallos del servicio. Para Desktop usa `npm run dev -- --desktop` con autorización aparte para tablas reales.

Más información · [development](development.md) · [testing](testing.md) · [backend.packaging](backend.packaging.md)
