# 应用清单

在 `dory.manifest.json` 使用 `schemaVersion: 2` 和 `apiVersion: 1`。页面 ID 和路径各自唯一。运行 `npm run check` 验证。旧清单及安装包无法加载。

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

`defaultView` 指向应用页面。连接扩展使用 `composed` 导航。数据源应用还可用 `full` 自行渲染导航。

相关文档 · [permissions](permissions.md) · [i18n](i18n.md) · [backend.permissions](backend.permissions.md) · [backend.contracts](backend.contracts.md)
