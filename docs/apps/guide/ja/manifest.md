# マニフェスト

`dory.manifest.json` に `schemaVersion: 2` と `apiVersion: 1` を指定します。ページ ID とパスは一意にし、`npm run check` で確認します。旧形式は読み込めません。

```json
{
  "schemaVersion": 2,
  "apiVersion": 1,
  "id": "example.events",
  "name": "Events",
  "publisher": "example",
  "version": "0.1.0",
  "type": "connection",
  "target": {
    "drivers": [
      "duckdb"
    ]
  },
  "permissions": [
    "schema.read",
    "data.read"
  ],
  "ui": {
    "root": "frontend/out",
    "entry": "/"
  },
  "workspace": {
    "mode": "composed",
    "defaultView": "events",
    "views": [
      {
        "id": "events",
        "title": "Events",
        "titleI18n": {
          "zh": "事件",
          "ja": "イベント",
          "es": "Eventos"
        },
        "path": "/"
      }
    ]
  }
}
```

`defaultView` はアプリ内のページです。接続アプリは `composed` を使います。データソースは `full` で自前のナビゲーションも描画できます。

関連ガイド · [permissions](permissions.md) · [i18n](i18n.md) · [backend.permissions](backend.permissions.md) · [backend.contracts](backend.contracts.md)
