# データソースアプリ

サーバーには `remote-driver`（API v2）、ローカルファイルには `directory-driver`（API v1）を使います。どちらもフロントエンドの開発なしで Dory Explorer を直接開きます。

Node.js 24 以降、開発キット 1.1.0 以降、対応ホスト（0.44.0 以降）が必要です。対応版の公開前は開発ビルドでインストールを検証します。独自の画面が必要なら `local-notes` または `blank-datasource` を選びます。

```bash
npx @getdory/create-app@1.2.0 my-db --template remote-driver --locale ja --yes
cd my-db
npm test
npm run check
npm run package
```

開発キット 1.2.0 と Dory 0.45.0 以降では、`orders-example` テンプレートで Work、Chart、Report の間でクエリ結果を共有できます。宣言した読み取りメソッドで `tableResult` または `tableResultPage` を返します。Knowledge には `describeMetadata` で `tableMetadata` を返します。部分的な結果とサンプリングしたフィールドを明示してください。手動更新は安全に再実行できる読み取り専用クエリに限ります。

サンプルの `items` を実際のデータベース操作に置き換えます。`dory.manifest.json` にフィールド、機能、メソッドを宣言します。`driver/src/index.ts` で `@getdory/app-protocol/driver` の `defineDriver` に `features` として `manifest.driver` を渡します。`open` は操作と `close` を返します。既定の接続テストは接続後に切断します。中断シグナルを渡し、読み取り専用の接続では書き込みを無効にします。

Explorer は `listTables`、`describeTable`、`scan` を使います。Work での書き込みには正確な `query` と、対応する `insert`、`update`、`delete` を実装します。ID の重複と古いバージョンは拒否し、実際の変更件数（0 または 1）を返します。承認と再読み取りは Work が担当します。接続を保存してから実データで検証してください。

ブラウザーでも CLI は OS の権限でドライバーを実行します。ディレクトリ指定では隔離されません。信頼できるコードとサンプルを使い、許可後のみ `npm run dev -- --desktop --directory /path/to/test-copy` を使います。

関連ガイド · [api.driver](api.driver.md) · [api.catalog](api.catalog.md) · [api.data](api.data.md)
