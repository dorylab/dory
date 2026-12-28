# 应用清单

`dory.manifest.json` · `schemaVersion: 2` · `npm run check`

远程服务选 `remote-driver`（API v2），本地目录选 `directory-driver`（API v1）。两者都直接打开 Dory Explorer，无需创建前端工程。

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

上面的连接扩展使用 `defaultView: "events"`. 纯驱动模板使用 `defaultView: "explorer"`, `mode: "composed"`, `minHostVersion: "0.44.0"`. [datasource](datasource.md)

相关文档 · [permissions](permissions.md) · [i18n](i18n.md) · [backend.permissions](backend.permissions.md) · [backend.contracts](backend.contracts.md)
