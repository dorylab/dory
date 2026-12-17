# アプリの種類

既存の ClickHouse、Doris、DuckDB、StarRocks 接続にページを追加する場合は `connection` を選びます。Log Viewer がこの方式を採用しています。接続は Dory が管理します。

LanceDB Studio のように接続フォーム、ドライバー、ワークスペースを提供する場合は `datasource` を選び、`local-notes` から始めます。ID を変更すると保存領域が変わります。

関連ガイド · [connection](connection.md) · [datasource](datasource.md) · [permissions](permissions.md)

両タイプとも `--backend typescript` で分離された TypeScript バックエンドを追加できます。Log Viewer と LanceDB Studio は Vite を使用し、画面とバックエンドで型を共有します。 [backend](backend.md)
