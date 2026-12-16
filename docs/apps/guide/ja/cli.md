# CLI リファレンス

導入後の `dory-app` または `npm run --silent docs -- api.data --json` を使います。`--locale`、`DORY_APP_LOCALE`、システム言語、英語の優先順です。`zh-CN`、`ja-JP`、`es-ES` も利用できます。

```bash
dory-app docs --search aggregate --json
dory-app docs api.data --locale ja
dory-app docs backend --locale ja
dory-app add backend --language typescript --json
dory-app generate --json
dory-app typecheck --json
dory-app doctor --json
dory-app preview --json
dory-app dev --desktop --channel beta
dory-app check --json
dory-app build --target web
dory-app package --target desktop --output dist --json
```

`docs` はプロジェクト外でもオフラインで使えます。通常は JSON 一件、`dev` と `preview` は一行一イベントです。翻訳文の代わりに `event` と `error.code`、ブラウザーの `ready` では `data.url` を読みます。非ゼロ終了は失敗です。

関連ガイド · [quickstart](quickstart.md) · [development](development.md)
