# Manifest

Edit `dory.manifest.json` and run `npm run check`. Keep schema and API at 1. Increment the app version for each release. IDs and page paths must be unique.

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

Set `defaultView` to a local page. A connection app uses `composed` navigation. A data source can also choose `full` and render its own navigation.

See also · [permissions](permissions.md) · [i18n](i18n.md) · [backend.permissions](backend.permissions.md) · [backend.contracts](backend.contracts.md)
