# 权限

每次会话检查 `context.capabilities`。列举视图声明 `schema.read`，查询声明 `data.read`，统计声明 `data.aggregate`。隐藏未获授权的操作并处理权限变化导致的失败。

`views.manage` 需要编辑连接权限，`workspace.openSqlConsole` 还需 SQL 权限。数据源通过 `hello` 协商能力和方法。不要嵌入凭据。

相关文档 · [api.app](api.app.md) · [api.views](api.views.md) · [api.workspace](api.workspace.md)
