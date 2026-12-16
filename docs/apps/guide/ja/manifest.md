# マニフェスト

`dory.manifest.json` を編集し `npm run check` を実行します。スキーマと API は 1 のまま公開ごとにアプリのバージョンを上げます。ID とページパスは一意にします。

```json
{
  "schemaVersion": 1,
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
