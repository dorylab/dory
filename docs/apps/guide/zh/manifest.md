# 应用清单

编辑 `dory.manifest.json` 后运行 `npm run check`。清单和 API 版本保持为 1，每次发布递增应用版本。视图 ID 和路径各自唯一。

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

`defaultView` 指向应用页面。连接扩展使用 `composed` 导航。数据源应用还可用 `full` 自行渲染导航。

相关文档 · [permissions](permissions.md) · [i18n](i18n.md) · [backend.permissions](backend.permissions.md) · [backend.contracts](backend.contracts.md)
