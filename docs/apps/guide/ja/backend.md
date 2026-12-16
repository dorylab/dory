# 初めてのバックエンド

どちらの Dory App でも必要なときだけ TypeScript を実行できます。最小の接続アプリとサンプルで試します。

Node.js 24 と npm を使います。公開前は `npx @getdory/create-app@latest` を `node /path/to/kit/create.mjs` に置き換えます。プレビュー中はプロセスを維持してください。

```bash
npx @getdory/create-app@latest my-greeting --template blank --backend typescript --locale ja --yes
cd my-greeting
npm run preview -- --locale ja
```

`backend/src/index.ts` の区切り文字を変え、再度 `greet` を呼び出して接続名を確認します。既存のアプリでは `npx dory-app add backend --language typescript` を実行し、生成された契約を確認して `frontend/src/App.tsx` からメソッドを呼び出します。UI だけのアプリでは省略できます。

関連ガイド · [backend.contracts](backend.contracts.md) · [api.backend](api.backend.md) · [backend.testing](backend.testing.md)
