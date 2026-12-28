# エージェントで開発

括弧内を要件に置き換え、開発エージェントに渡します。例として ClickHouse の API ログをステータス別に絞り込み、詳細を表示します。

```text
【要件】を満たす Dory App を作成してください。dory-app-dev スキルまたはプロジェクトの AGENTS.md に従い、新しいデータソースには remote-driver または directory-driver と標準の Explorer を使います。独自画面の場合は 4 言語の UI を実装してください。サンプルでプレビューとテストを行ってローカルでパッケージ化してください。プレビュー、実行コマンド、検証結果、成果物のパスを共有してください。実データの利用、署名、公開には個別に許可を求めてください。 必要に応じて TypeScript バックエンドを追加し、模擬サービスで試してください。データ送信前に許可を得てください。
```

公開後は次のコマンドで開発スキルを導入します。公開前はキット内の `skills/dory-app-dev` またはプロジェクトの `AGENTS.md` を使用します。

```bash
npx skills add dorylab/skills --skill dory-app-dev
```

Codex では `codex plugin marketplace add dorylab/skills` を実行して Dory App Developer を選択します。差分、プレビュー、テスト結果を確認します。依頼文に認証情報を含めないでください。

関連ガイド · [quickstart](quickstart.md) · [examples](examples.md) · [cli](cli.md) · [testing](testing.md) · [backend](backend.md)
