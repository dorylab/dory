# Lint と書式

ESLint は `eslint.config.mjs`、Prettier は `.prettierrc.json` を読みます。`npm run format` を実行したらコミット前に差分を確認します。CI では検査だけを実行します。

```bash
npm run generate
npm run typecheck
npm run lint
npm run format:check
npm test
# カスタム画面のみ
npm run test:ui
npm run check
```

[testing](testing.md) · [cli](cli.md)
