# バックエンドの権限

各メソッドに呼び出し元のページと必要な操作を宣言します。実際の権限はユーザーとセッションによって決まります。

`backend.methods` の `views` にはワークスペースのページ ID を指定します。データビューの UUID は別です。アプリの権限やドライバーの機能から必要な項目だけを指定します。インストール前に署名済みの権限を確認します。

```bash
npm run docs -- permissions --locale ja
npm run check
```

Desktop ではユーザーが承認します。Web では管理者がインストールし、組織と個人の接続権限も適用されます。操作前に `context.backend?.methods` を確認します。セッション終了時は古い処理を止め、コンテキストを取得し直します。

関連ガイド · [permissions](permissions.md) · [backend.services](backend.services.md) · [api.backend](api.backend.md)
