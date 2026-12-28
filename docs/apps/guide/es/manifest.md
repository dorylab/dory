# Manifiesto

`dory.manifest.json` · `schemaVersion: 2` · `npm run check`

Usa `remote-driver` para un servidor (API v2) o `directory-driver` para archivos (API v1). Ambos abren Dory Explorer directamente sin un proyecto de interfaz.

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

Para la extensión de conexión anterior, usa `defaultView: "events"`. Las plantillas de controlador usan `defaultView: "explorer"`, `mode: "composed"`, `minHostVersion: "0.44.0"`. [datasource](datasource.md)

Más información · [permissions](permissions.md) · [i18n](i18n.md) · [backend.permissions](backend.permissions.md) · [backend.contracts](backend.contracts.md)
