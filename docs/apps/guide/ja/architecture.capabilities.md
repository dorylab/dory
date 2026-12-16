# ホスト機能のプロトコル

メソッド名と `input` に一致する JSON 値を渡します。ホストは現在のアプリ、画面、接続、ユーザー、組織に限定し、各操作と結果の返却前にセッションを確認します。

`ctx.data.query` は名前付きビュー、`ctx.data.scan` は現在のドライバーを使います。進捗とチャンクを順に処理し、検証済みの結果を受け取ります。`AbortController` でキャンセルします。エラーや権限の取り消しで処理を終了し、書き込みを再試行する場合は冪等性を確認します。

[backend.permissions](backend.permissions.md) · [backend.streaming](backend.streaming.md) · [backend.queries](backend.queries.md)
