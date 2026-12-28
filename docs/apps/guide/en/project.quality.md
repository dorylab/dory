# Linting and formatting

Run ESLint with `eslint.config.mjs` and Prettier with `.prettierrc.json`. Use `npm run format` to apply formatting, then review the diff before committing. CI runs the non-writing checks.

```bash
npm run generate
npm run typecheck
npm run lint
npm run format:check
npm test
# For custom pages only
npm run test:ui
npm run check
```

[testing](testing.md) · [cli](cli.md)
