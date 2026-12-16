# React と Vite

`frontend/src/main.tsx` に `DoryProvider` を一度だけ配置し、編集するコンポーネントの外に置きます。`frontend/src/App.tsx` を編集し、CSS Modules と TanStack Query を使います。

別名とプラグインは `vite.config.ts` で設定します。ブラウザー、Desktop、配布用ビルドは `frontend` と同じ設定を共有します。各ページのディレクトリに `index.html` を用意し、公開される `frontend/public` に機密ファイル、リンク、サービス設定を置かないでください。

[frontend.hmr](frontend.hmr.md) · [theme](theme.md) · [i18n](i18n.md)
