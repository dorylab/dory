# 热更新

运行 `npm run preview` 并输入草稿，分别修改标题和 CSS。Vite 与 React Fast Refresh 会保留兼容修改的输入内容。改变 Hook 顺序可能重置状态。

使用 `npm run dev -- --desktop` 测试配对快照通道。修改后端后无需刷新页面，再次调用方法即可。在检查器中确认版本、耗时、方法和错误。构建失败时仍可使用上个有效后端。修改契约或驱动可能重建会话，批准前先审查新增权限。

[development](development.md) · [backend.testing](backend.testing.md) · [backend.generated](backend.generated.md)
