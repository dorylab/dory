# 外部サービスとシークレット

サービス名と操作名を使います。接続先と認証情報は Dory が管理します。

`event-explorer --backend typescript` では `backend.services` の `model.generate` に POST、`/v1/summary`、ストリーム、Bearer 認証を宣言します。プレビューでは次の模擬データの断片を変更して画面を確認できます。

```bash
cat fixtures/services/model/generate.json
npm run preview -- --locale ja
```

メソッドにサービス名、`http.request`、`data.export` を宣言します。Dory で承認された HTTPS 宛先を設定し、接続データの送信には別途同意を得ます。トークンを入力、ログ、保存領域、サンプル、配布物に含めません。未設定や拒否でも他の機能は使えるようにします。

関連ガイド · [backend.permissions](backend.permissions.md) · [backend.streaming](backend.streaming.md) · [backend.testing](backend.testing.md)
