# Pruebas

Explorer usa `listTables`, `describeTable` y `scan`. Para escribir desde Work implementa `query` por ID y las operaciones admitidas entre `insert`, `update` y `delete`. Rechaza identificadores duplicados y versiones obsoletas. Devuelve 0 o 1 según las filas afectadas. Work gestiona la aprobación y vuelve a consultar el registro. Guarda la conexión y verifica la persistencia con datos de prueba.

Usa Vitest y Testing Library en local. Instala Chromium solo para ejecutar Playwright o las pruebas de CI.

```bash
npm test
npm run check
npm run build
# Solo para páginas propias
npm run test:ui
npx playwright install chromium
npm run test:e2e
```

Prueba cuatro idiomas, ambos temas, resultados vacíos, cancelación, permisos revocados y actualización al guardar. Indica fallos y plataformas pendientes.

Más información · [packaging](packaging.md) · [permissions](permissions.md)
