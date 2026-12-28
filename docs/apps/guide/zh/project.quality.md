# 静态检查和格式化

ESLint 使用 `eslint.config.mjs`，Prettier 使用 `.prettierrc.json`。运行 `npm run format` 会写入文件，提交前检查差异。CI 使用只读检查。

```bash
npm run generate
npm run typecheck
npm run lint
npm run format:check
npm test
# 仅适用于自定义页面
npm run test:ui
npm run check
```

[testing](testing.md) · [cli](cli.md)
