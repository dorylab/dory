# フルスタックアプリの配布

画面と必要なバックエンド、ネイティブドライバーを同一バージョンで配布します。

依存関係を固定し、ロックファイルをコミットします。ルートで実行し、各環境のチェックサムとカタログを確認します。

```bash
npm run build
npm run --silent package -- --target all --json
```

公開範囲は `frontend/out` のみです。配布物の `backend/index.js` と `backend/contract.json` を確認します。接続アプリは一括で、ドライバーは macOS arm64 と Linux x64 または arm64 で個別にビルドします。App Center には審査済み署名カタログと対応ホストが必要です。署名鍵は別管理します。

関連ガイド · [packaging](packaging.md) · [publishing](publishing.md) · [backend.permissions](backend.permissions.md)
