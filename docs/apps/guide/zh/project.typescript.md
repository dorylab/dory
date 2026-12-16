# TypeScript 编译环境

运行 `npm run typecheck` 会检查所有实际目标，包括工具和测试。根配置只列出项目引用，单独运行 `tsc --noEmit` 可能漏报。

只有前端能使用 DOM 类型。`shared` 和 `backend` 采用 ES2022 和 `types: []`。通过 `ctx.signal` 处理取消，通过 `ctx.http` 调用命名服务。遇到 `fetch`、`process` 或 `node:fs` 报错时，请将 Node 依赖留在驱动或构建工具中。

[project.structure](project.structure.md) · [backend.runtime](backend.runtime.md) · [backend.generated](backend.generated.md)
