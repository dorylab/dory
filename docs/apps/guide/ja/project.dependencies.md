# 依存関係

Node.js 24 と npm を使います。ルートの `package-lock.json` はフロントエンド、バックエンド、ツールで共有し、データソースでは `driver/package-lock.json` もコミットします。

ルートで `npm ci`、データソースではさらに `npm ci --prefix driver` を実行します。バックエンドはネイティブ拡張やホスト API に依存しない純粋な JavaScript を使います。OS 依存のライブラリはドライバーに置き、スクリプト実行前に依存を確認します。

[project.quality](project.quality.md) · [datasource](datasource.md) · [packaging](packaging.md)
