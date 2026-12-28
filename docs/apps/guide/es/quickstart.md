# Tu primera aplicación

Usa Node.js 24 o superior y npm en una carpeta vacía. Antes de publicar en npm sustituye la primera línea por `node /path/to/kit/create.mjs my-events --template event-explorer --yes`. El kit sirve seis paquetes de Dory localmente. Otras dependencias pueden requerir red.

Usa `remote-driver` para un servidor (API v2) o `directory-driver` para archivos (API v1). Ambos abren Dory Explorer directamente sin un proyecto de interfaz. [datasource](datasource.md)

```bash
npx @getdory/create-app@latest my-events --template event-explorer --locale es --yes
cd my-events
npm run preview -- --locale es
```

Abre la dirección mostrada, filtra eventos y cambia el idioma. Edita un título de React y guarda. Mantén la CLI activa y ejecuta `npm test` y `npm run check` en otra terminal. Pulsa Ctrl+C para detenerla.

Más información · [development](development.md) · [testing](testing.md) · [packaging](packaging.md) · [backend](backend.md)
