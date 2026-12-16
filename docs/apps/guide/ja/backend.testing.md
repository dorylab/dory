# デバッグとテスト

実際のデータベースに接続する前に、サンプルで契約の両側を検証します。

最初の端末で `npm run preview` を起動します。React の見出しとハンドラーを別々に変更し、次の呼び出しへの反映と、ビルド失敗時の前バージョン維持を確認します。別の端末で次を実行します。

```bash
npm test
npm run typecheck
npm run --silent check -- --json
```

`@getdory/app-kit/testing.mjs` の `compileBackend` でテスト用にビルドし、`runBackend` と模擬操作で実行します。権限拒否、不正入力、キャンセル、サービス障害を試します。Desktop は `npm run dev -- --desktop` で起動し、実テーブルは別途許可を得ます。

関連ガイド · [development](development.md) · [testing](testing.md) · [backend.packaging](backend.packaging.md)
