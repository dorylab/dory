# Manifest

`dory.manifest.json` · `schemaVersion: 2` · `npm run check`

Use `remote-driver` for a server (API v2) or `directory-driver` for files (API v1). Both open Dory Explorer directly without a frontend project.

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

For the connection extension above, set `defaultView: "events"`. The driver templates use `defaultView: "explorer"`, `mode: "composed"`, `minHostVersion: "0.44.0"`. [datasource](datasource.md)

See also · [permissions](permissions.md) · [i18n](i18n.md) · [backend.permissions](backend.permissions.md) · [backend.contracts](backend.contracts.md)
