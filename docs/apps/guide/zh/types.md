# 应用类型

已有 ClickHouse、Doris、DuckDB 或 StarRocks 连接需要增加页面时，选择 `connection`。连接由 Dory 管理，Log Viewer 采用此模式。

需要新的连接表单、驱动和工作空间时，选择 `datasource`，例如 LanceDB Studio。可从 `local-notes` 开始。更改应用 ID 会切换存储空间。

相关文档 · [connection](connection.md) · [datasource](datasource.md) · [permissions](permissions.md)

两类应用都可通过 `--backend typescript` 添加隔离的 TypeScript 后端。Log Viewer 与 LanceDB Studio 使用 Vite，前后端共享类型契约。 [backend](backend.md)
