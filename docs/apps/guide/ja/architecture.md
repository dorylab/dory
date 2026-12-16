# アーキテクチャ

静的ページはサンドボックス内で動作します。SDK は MessageChannel 経由で型付きメッセージを送り、ホストが毎回セッション、利用者、接続、権限を検証します。

ブラウザーではローカル CLI とサンプルを使用します。Desktop は一時ビューを許可できます。審査済みビルドは Desktop または対応 Web/Docker で動作します。画面終了時にクライアントを破棄します。

関連ガイド · [types](types.md) · [development](development.md) · [packaging](packaging.md)
