# 権限

セッションごとに `context.capabilities` を確認します。ビュー一覧に `schema.read`、検索に `data.read`、集計に `data.aggregate` を宣言します。未許可の操作を隠し、権限変更後の拒否を処理します。

`views.manage` には接続の編集権限、`workspace.openSqlConsole` には SQL 権限も必要です。データソースは `hello` で機能とメソッドを合意します。認証情報を埋め込まないでください。

関連ガイド · [api.app](api.app.md) · [api.views](api.views.md) · [api.workspace](api.workspace.md)
