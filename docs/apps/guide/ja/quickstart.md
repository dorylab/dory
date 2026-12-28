# 初めてのアプリ

空のディレクトリで Node.js 24 以上と npm を使います。npm 公開前は最初の行を `node /path/to/kit/create.mjs my-events --template event-explorer --yes` に置き換えます。キットには Dory の 6 パッケージがあり、他の依存関係には通信が必要な場合があります。

サーバーには `remote-driver`（API v2）、ローカルファイルには `directory-driver`（API v1）を使います。どちらもフロントエンドの開発なしで Dory Explorer を直接開きます。 [datasource](datasource.md)

```bash
npx @getdory/create-app@latest my-events --template event-explorer --locale ja --yes
cd my-events
npm run preview -- --locale ja
```

表示された URL を開き、イベントを絞り込んで言語を変更します。React の見出しを編集して保存します。CLI を起動したまま別の端末で `npm test` と `npm run check` を実行します。Ctrl+C で停止します。

関連ガイド · [development](development.md) · [testing](testing.md) · [packaging](packaging.md) · [backend](backend.md)
