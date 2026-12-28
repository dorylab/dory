# アプリの種類

既存の ClickHouse、Doris、DuckDB、StarRocks 接続にページを追加する場合は `connection` を選びます。Log Viewer がこの方式を採用しています。接続は Dory が管理します。

サーバーには `remote-driver`（API v2）、ローカルファイルには `directory-driver`（API v1）を使います。どちらもフロントエンドの開発なしで Dory Explorer を直接開きます。

関連ガイド · [connection](connection.md) · [datasource](datasource.md) · [permissions](permissions.md)

Vite テンプレートで利用可能 `--backend typescript`. [backend](backend.md)
