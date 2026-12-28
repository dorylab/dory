# Análisis y formato

ESLint lee `eslint.config.mjs` y Prettier usa `.prettierrc.json`. Revisa los cambios de `npm run format` antes de confirmar. En CI ejecuta las comprobaciones sin modificar archivos.

```bash
npm run generate
npm run typecheck
npm run lint
npm run format:check
npm test
# Solo para páginas propias
npm run test:ui
npm run check
```

[testing](testing.md) · [cli](cli.md)
