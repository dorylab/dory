# 应用类型

已有 ClickHouse、Doris、DuckDB 或 StarRocks 连接需要增加页面时，选择 `connection`。连接由 Dory 管理，Log Viewer 采用此模式。

远程服务选 `remote-driver`（API v2），本地目录选 `directory-driver`（API v1）。两者都直接打开 Dory Explorer，无需创建前端工程。

相关文档 · [connection](connection.md) · [datasource](datasource.md) · [permissions](permissions.md)

Vite 模板支持 `--backend typescript`. [backend](backend.md)
