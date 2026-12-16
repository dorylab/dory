# パッケージ化

`dist` に未署名の審査用ファイルを作成します。`catalog-entry.json` と `.doryapp` のサイズ、SHA-256 を照合します。利用者データや鍵は除外します。プレビューにインストールは不要です。

```bash
npm run package
ls dist
```

接続アプリは Desktop と Web に対応します。Web パスには ID とバージョンを含めます。ネイティブドライバーは対象 OS と CPU ごとに専用手順でビルドします。

関連ガイド · [publishing](publishing.md) · [testing](testing.md)
