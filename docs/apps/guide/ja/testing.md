# テスト

Explorer は `listTables`、`describeTable`、`scan` を使います。Work での書き込みには正確な `query` と、対応する `insert`、`update`、`delete` を実装します。ID の重複と古いバージョンは拒否し、実際の変更件数（0 または 1）を返します。承認と再読み取りは Work が担当します。接続を保存してから実データで検証してください。

Vitest と Testing Library を実行します。Chromium のインストールは Playwright または CI の実行時だけ必要です。

```bash
npm test
npm run check
npm run build
# カスタム画面のみ
npm run test:ui
npx playwright install chromium
npm run test:e2e
```

4 言語、両テーマ、空の結果、中断、権限失効、保存時の更新を確認します。失敗コマンドと未検証環境を記録します。

関連ガイド · [packaging](packaging.md) · [permissions](permissions.md)
