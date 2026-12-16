# データソースアプリ

`local-notes` で `driver/src/index.ts` を編集し、成果物 `driver/index.cjs` を宣言します。`hello` で `protocolVersion: 1` と機能、メソッドを返し、接続ごとに `test`、`open`、`capabilities`、読み取り、`close` を実装します。

ブラウザーでも CLI は OS の権限でドライバーを実行します。ディレクトリ指定では隔離されません。信頼できるコードとサンプルを使い、許可後のみ `npm run dev -- --desktop --directory /path/to/test-copy` を使います。

関連ガイド · [api.driver](api.driver.md) · [api.catalog](api.catalog.md) · [api.data](api.data.md)
