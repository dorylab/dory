# ローカル開発

Apple Silicon Mac に開発対応の Dory Desktop を導入します。CLI を起動しパスを確認して承認します。インスペクターでリクエストと権限を確認します。ブラウザーでは `npm run preview` を使います。

```bash
npm run doctor
npm run dev -- --desktop
```

Vite はコンポーネントを更新します。Next.js の静的出力後は再読み込みします。起動しない場合はチャネル（`--channel beta`）を確認して `doctor` を再実行します。マニフェスト変更には再承認が必要です。

関連ガイド · [cli](cli.md) · [testing](testing.md)
