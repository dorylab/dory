# 示例与模板

创建时使用 `--template`。每个 Vite 模板都包含 React、TypeScript、测试和项目指南。

远程服务选 `remote-driver`（API v2），本地目录选 `directory-driver`（API v1）。两者都直接打开 Dory Explorer，无需创建前端工程。 [datasource](datasource.md)

- `event-explorer` — 查询事件，聚合命名视图。
- `blank` — 从只读元数据开始。
- `local-notes` — 分页浏览笔记，调用 `countPinned`。
- `blank-datasource` — 自定义本地驱动和页面。

[Log Viewer](https://github.com/dorylab/dory-apps/releases/latest) 可在已有连接上搜索日志。[LanceDB Studio](https://github.com/dorylab/lancedb-studio) 可添加新的数据源。

```bash
npx @getdory/create-app@latest my-notes --template local-notes --yes
cd my-notes
npm run preview
```

相关文档 · [types](types.md) · [datasource](datasource.md) · [connection](connection.md)
