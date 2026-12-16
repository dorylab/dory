# テスト

Vitest と Testing Library を実行します。Chromium のインストールは Playwright または CI の実行時だけ必要です。

```bash
npm test
npm run test:ui
npx playwright install chromium
npm run test:e2e
npm run check
npm run build
```

4 言語、両テーマ、空の結果、中断、権限失効、保存時の更新を確認します。失敗コマンドと未検証環境を記録します。

関連ガイド · [packaging](packaging.md) · [permissions](permissions.md)
