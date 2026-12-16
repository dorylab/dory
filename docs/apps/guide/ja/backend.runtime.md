# 実行環境の互換性

TypeScript と純粋な JavaScript ライブラリをまとめ、分離された QuickJS で実行します。

呼び出しごとに新しいメモリーを使います。永続化とホスト機能には `ctx` を使います。Node 組み込み、グローバル fetch、環境変数、ネイティブモジュール、動的インポート、ローカルファイルは使えません。ネイティブ処理は審査済みドライバーに限定します。

```bash
npm run --silent check -- --json
```

JS ヒープ 64 MiB、入力 1 MiB、出力 4 MiB、ホスト操作 32 回が上限です。通常は 30 秒、ストリームは 120 秒、無通信は 30 秒です。大量データはページ分割し、UI から必要時に呼び出します。常駐処理はありません。

関連ガイド · [backend.queries](backend.queries.md) · [backend.storage](backend.storage.md) · [backend.testing](backend.testing.md)
