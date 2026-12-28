# 公開

データソースには `local.*` 以外の固定 ID、発行者、`package.json` の `description` を設定します。両方のロックファイルと新しいバージョンを `main` にコミットします。許可を得てから公開します。

```bash
gh workflow run ci.yml --ref main -f publish=true
```

ワークフローは macOS arm64、Linux x64、Linux arm64 向けのテストとビルドを実行し、検証用ハッシュと来歴証明を添えて GitHub に公開します。初回は生成した `<id>.registration.json` と `<id>.manifest.json` を [dorylab/dory-apps](https://github.com/dorylab/dory-apps) の `catalog/requests/` に提出します。管理者がリポジトリ、ワークフロー、マニフェストと権限を確認します。

承認後のカタログ署名は App Center が行います。通常の更新は検証後に自動反映されます。権限、配布元、ワークフローなどの審査項目を変更したら再申請します。検証失敗時は前のカタログを維持します。旧チャネルは保持し、署名鍵をプラグインに保存しません。

関連ガイド · [packaging](packaging.md) · [permissions](permissions.md)
