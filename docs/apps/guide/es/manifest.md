# Manifiesto

Usa `schemaVersion: 2` y `apiVersion: 1` en `dory.manifest.json`. Asigna identificadores y rutas únicos. Ejecuta `npm run check`. El host rechaza manifiestos y archivos antiguos.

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

Apunta `defaultView` a una página local. Las extensiones usan `composed`. Una fuente también puede usar `full` para dibujar su propia navegación.

Más información · [permissions](permissions.md) · [i18n](i18n.md) · [backend.permissions](backend.permissions.md) · [backend.contracts](backend.contracts.md)
