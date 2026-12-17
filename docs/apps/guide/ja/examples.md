# サンプルとテンプレート

作成時に `--template` で選択します。Vite テンプレートには React、TypeScript、テスト、プロジェクトガイドが含まれます。

- `event-explorer` — イベントの検索とビューの集計。
- `blank` — 読み取り専用メタデータ。
- `local-notes` — ノートのページ表示と `countPinned`。
- `blank-datasource` — ローカルドライバーと画面の編集。

[log-viewer](https://github.com/dorylab/dory-apps/releases/latest) では既存の接続でログを検索できます。[LanceDB Studio](https://github.com/dorylab/lancedb-studio) は新しいデータソースを追加します。

```bash
npx @getdory/create-app@latest my-notes --template local-notes --yes
cd my-notes
npm run preview
```

関連ガイド · [types](types.md) · [datasource](datasource.md) · [connection](connection.md)
