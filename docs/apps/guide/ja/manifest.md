# マニフェスト

`dory.manifest.json` · `schemaVersion: 2` · `npm run check`

サーバーには `remote-driver`（API v2）、ローカルファイルには `directory-driver`（API v1）を使います。どちらもフロントエンドの開発なしで Dory Explorer を直接開きます。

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

上の接続拡張の設定 `defaultView: "events"`. ドライバーテンプレートの設定 `defaultView: "explorer"`, `mode: "composed"`, `minHostVersion: "0.44.0"`. [datasource](datasource.md)

関連ガイド · [permissions](permissions.md) · [i18n](i18n.md) · [backend.permissions](backend.permissions.md) · [backend.contracts](backend.contracts.md)
