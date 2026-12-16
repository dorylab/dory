# ローカル開発

Apple Silicon Mac に開発対応の Dory Desktop を導入します。CLI を起動しパスを確認して承認します。インスペクターでリクエストと権限を確認します。ブラウザーでは `npm run preview` を使います。

```bash
npm run doctor
npm run dev -- --desktop
```

リクエスト、権限、診断を確認します。マニフェストの変更は再承認します。Desktop が開かない場合は `--channel beta` を確認し、`npm run doctor` を実行します。

関連ガイド · [cli](cli.md) · [testing](testing.md)
