# プロジェクト構成

npm はルートで実行します。React の画面は `frontend/src` に置き、必要な場合に `backend/src/index.ts` と `shared/contract.ts` を追加します。データソースは独立した npm プロジェクトの `driver/src/index.ts` も使います。

サーバーには `remote-driver`（API v2）、ローカルファイルには `directory-driver`（API v1）を使います。どちらもフロントエンドの開発なしで Dory Explorer を直接開きます。 [datasource](datasource.md)

`dory.config.json` でツールとサンプルを選び、`dory.manifest.json` に画面、権限、メソッドを書きます。`.dory/` はコミットせず、実行に必要な成果物だけを配布します。

```json
{
  "frontend": { "toolchain": "vite", "root": "frontend" },
  "backend": { "language": "typescript", "entry": "backend/src/index.ts", "contract": "shared/contract.ts" },
  "development": { "data": "fixtures/data", "services": "fixtures/services" }
}
```

[manifest](manifest.md) · [project.typescript](project.typescript.md) · [project.dependencies](project.dependencies.md)
