# 运行时规范

宿主按发行清单中的运行时和 ABI 选择执行器。目前只接受 `javascript` ABI 1。QuickJS 位于独立进程内，每次调用使用独立内存。未知 ABI 在激活前被拒绝。

`backend/index.js` 不超过 4 MiB，`backend/contract.json` 不超过 1 MiB。摘要覆盖文件字节、路径、运行时、ABI 和规范化契约。模拟服务只影响开发版本。Python、Rust、Go 仍处于架构设计阶段。应用无法安装解释器。

[architecture.capabilities](architecture.capabilities.md) · [backend.runtime](backend.runtime.md) · [backend.packaging](backend.packaging.md)
