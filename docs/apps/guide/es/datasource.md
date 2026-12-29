# Aplicaciones de fuente de datos

Usa `remote-driver` para un servidor (API v2) o `directory-driver` para archivos (API v1). Ambos abren Dory Explorer directamente sin un proyecto de interfaz.

Usa Node.js 24+, el kit 1.1.0+ y un host compatible (0.44.0+). Hasta que se publique el host, verifica la instalación con una compilación de desarrollo. Para crear una interfaz propia usa `local-notes` o `blank-datasource`.

```bash
npx @getdory/create-app@1.2.0 my-db --template remote-driver --locale es --yes
cd my-db
npm test
npm run check
npm run package
```

Con el kit 1.2.0 y Dory 0.45.0 o posterior, usa la plantilla `orders-example` para compartir resultados entre Work, Chart y Report. Devuelve `tableResult` o `tableResultPage` desde los métodos de lectura declarados. Para Knowledge, devuelve `tableMetadata` desde `describeMetadata`. Indica si los resultados son parciales o los campos proceden de una muestra. Activa la actualización manual solo para consultas de lectura que se puedan repetir de forma segura.

Sustituye el almacén de ejemplo `items` por llamadas al cliente de la base de datos. Declara campos, capacidades y métodos en `dory.manifest.json`. En `driver/src/index.ts` usa `defineDriver` de `@getdory/app-protocol/driver` y pasa `manifest.driver` como `features`. Implementa `open` para devolver las operaciones y `close`. La prueba predeterminada abre y cierra el cliente. Propaga la cancelación y limita las cuentas de lectura.

Explorer usa `listTables`, `describeTable` y `scan`. Para escribir desde Work implementa `query` por ID y las operaciones admitidas entre `insert`, `update` y `delete`. Rechaza identificadores duplicados y versiones obsoletas. Devuelve 0 o 1 según las filas afectadas. Work gestiona la aprobación y vuelve a consultar el registro. Guarda la conexión y verifica la persistencia con datos de prueba.

Incluso en el navegador la CLI ejecuta el controlador con tus permisos del sistema. Elegir una carpeta no lo aísla. Usa código de confianza y ejemplos. Solo con autorización usa `npm run dev -- --desktop --directory /path/to/test-copy`.

Más información · [api.driver](api.driver.md) · [api.catalog](api.catalog.md) · [api.data](api.data.md)
