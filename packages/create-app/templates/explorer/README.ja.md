# Dory Explorer ドライバー

[English](README.md) · [简体中文](README.zh.md) · 日本語 · [Español](README.es.md)

Node.js 24+ と Dory 0.44.0+ が必要です。依存関係のインストールを省略した場合は `npm install` を実行します。`npm run preview -- --locale ja` はブラウザーでサンプルを読み取り専用で表示します。対応する Dory Desktop では `npm run dev` で Explorer を開きます。Ctrl+C で停止します。ローカルの資料は `npm run docs -- api.driver --locale ja` で確認できます。

## サンプルの置き換え

`dory.manifest.json` の `apiVersion` を確認します。

- **API v2** は `endpoint` に HTTP のベース URL を指定します。`GET /items` で JSON 配列を取得し、`POST /items` で 1 件の JSON を送信します。作成は 201、重複は 409 を返します。プレビューはメモリ上のデータ、テストは一時的なローカルサーバーを使います。
- **API v1** は専用ディレクトリに 1 件ずつ JSON を保存します。例として `apple.json` に `{"id":"apple","name":"Apple"}` を保存します。プレビューは `fixtures/data/`、テストは一時コピーを使います。

`driver/src/index.ts` のクライアントと `driver/src/items.ts` のデータ操作を置き換えます。依存関係は `npm install --prefix driver <client>` で追加します。接続項目と機能をマニフェストで宣言し、ページ分割、入力検証、キャンセル処理を維持します。接続画面、Explorer、Work の承認と再読み込みによる確認は Dory が担当します。互換性のための HTML は自動生成されます。

テスト用の接続で Work に `items` を照会し、ID `orange`、名前 `Orange` の追加を依頼します。承認カードを確認し、承認後に同じ ID で照会して結果を確認します。

## 確認と公開

```sh
npm run typecheck && npm run lint && npm run format:check
npm test && npm run check && npm run build && npm run package
```

`dist/` を確認し、両方のロックファイルをコミットします。`dory.manifest.json` のアプリ ID（`local.*`）と発行元（`local`）を正式な値に変更し、一意の `driver.id` を設定します。`package.json` のバージョンを一致させ、description を 1〜1000 文字で記入します。GitHub の `main` で **Verify and package** の **publish** を選択して実行します。3 環境の成果物と来歴証明が生成されます。初回はリリースのマニフェストと登録 JSON を App Center の審査に提出します。互換性のある更新は自動署名・公開されます。権限や公開元が変わる場合は再審査が必要です。秘密鍵をプラグインに含めないでください。
