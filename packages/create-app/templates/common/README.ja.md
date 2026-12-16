# Dory App を開発する

[English](README.md) · [简体中文](README.zh.md) · 日本語 · [Español](README.es.md)

Node.js 24 以降と npm を使います。依存関係のインストールをスキップした場合は `npm install` を実行してください。初回のインストールにはネットワークが必要な場合があります。インストール後はオフラインでドキュメントを参照できます。

```sh
npm run docs -- quickstart --locale ja
npm run preview -- --locale ja
```

ターミナルを開いたまま、`frontend/src/App.tsx` の日本語タイトルを編集して保存すると、Fast Refresh で変更を確認できます。ブラウザーのツールバーで言語を切り替えられます。Ctrl+C でプレビューを停止します。

## エージェントで開発する

> AGENTS.md を読み、サンプルデータでアプリを起動してください。【必要な機能】を実装し、プレビューで操作を確認してローカルでパッケージ化してください。プレビュー URL、テスト結果、パッケージの保存先を教えてください。

Skill をインストールしていなくてもプロジェクトのガイドを使えます。API の説明は `npm run docs -- api.data --locale ja` で確認できます。エージェントは `npm run --silent docs -- agent --locale ja --json` で開発手順を取得できます。

## Dory でデバッグする

Apple Silicon 搭載の Mac で `npm run dev -- --desktop` を実行し、Dory Desktop でプロジェクトを承認してください。開発ツールバーでリクエスト、エラー、権限を確認できます。起動しない場合は `npm run doctor` を実行してください。マニフェストを変更すると再承認が必要になる場合があります。

`dory.manifest.json` の `type` を確認し、必要最小限の権限を宣言して実際の許可を確認します。認証情報をアプリに保存しないでください。

- **connection** は既存の接続にツールを追加します。イベントエクスプローラーで `timeout` を検索してみてください。ブラウザーではサンプルデータのみを使います。実データを使う場合は Desktop で接続とテーブルを 1 つずつ選択し、フィールドの対応を確認して個別に承認します。`useViewQuery()` で一時的な読み取り専用ビューを参照できます。
- **datasource** はブラウザーでのプレビュー時も、現在の OS ユーザーの権限で `driver/src/index.ts` を実行します。実行前にコードを確認してください。テンプレートは `fixtures/data/notes.json` を読み込みます。`npm run dev -- --desktop --directory /absolute/path` に指定するのは明示的に承認されたディレクトリに限ります。ドライバーの依存関係とロックファイルは `driver/` に置き、レコードは SDK 経由で取得します。

## テストとパッケージ化

`npm run typecheck`、`npm test`、`npm run check`、`npm run build`、`npm run package` の順に実行します。`dist/` で審査用の未署名パッケージとチェックサムを確認します。接続型では Desktop と Linux の 2 種類のパッケージをまとめて生成します。データソース型では現在の環境向けに生成します。GitHub Actions で macOS arm64 と Linux x64/arm64 向けに個別にビルドできます。

申請前に発行者と一意のアプリ ID を設定してください。App Center での公開には公式の審査と署名が必要です。

## 任意の TypeScript バックエンド

フロントエンドのみのプロジェクトで `npx dory-app add backend --language typescript` を一度実行します。`shared/contract.ts` の Zod 契約を編集し、`npm run generate` の後で `@dory/generated` から型 `BackendMethods` を読み込みます。`backend/src/index.ts` で実装し、ホストへのアクセスには `ctx` を使います。モックは `fixtures/services/` に置き、各メソッドには必要最小限の権限を与えます。

`npm run lint`、`npm run format:check`、`npm run test:ui` を実行します。最初に `npx playwright install chromium` でブラウザーを導入し、`npm run test:e2e` でプレビューを検証します。
