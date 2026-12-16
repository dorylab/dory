# Pruebas

Usa Vitest y Testing Library en local. Instala Chromium solo para ejecutar Playwright o las pruebas de CI.

```bash
npm test
npm run test:ui
npx playwright install chromium
npm run test:e2e
npm run check
npm run build
```

Prueba cuatro idiomas, ambos temas, resultados vacíos, cancelación, permisos revocados y actualización al guardar. Indica fallos y plataformas pendientes.

Más información · [packaging](packaging.md) · [permissions](permissions.md)
