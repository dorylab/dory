# TypeScript の環境

`npm run typecheck` でツールやテストを含む全対象を検査します。ルートは参照のみなので `tsc --noEmit` だけではエラーを見落とします。

DOM 型を使えるのはフロントエンドだけです。`shared` と `backend` は ES2022 と `types: []` を使い、キャンセルに `ctx.signal`、登録サービスに `ctx.http` を使います。`fetch`、`process`、`node:fs` のエラーは環境の境界を示します。Node の依存はドライバーかツールに置きます。

[project.structure](project.structure.md) · [backend.runtime](backend.runtime.md) · [backend.generated](backend.generated.md)
