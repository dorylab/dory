# 语言工具链规范

Kit 读取 `dory.config.json` 中的 `backend.language`。目前只注册 `typescript`，选择其他语言会返回 `UNSUPPORTED_BACKEND_LANGUAGE`。

适配器检测工具、检查源码、生成可移植契约、编译产物并列出监听路径。Zod 契约在隔离环境中求值，输出采用 JSON Schema 2020-12 的受限子集和 `contractVersion: 1`。大整数显式使用字符串。未来的编译器可输出相同的契约并复用前端类型生成器。

[architecture.runtime](architecture.runtime.md) · [backend.generated](backend.generated.md) · [backend.contracts](backend.contracts.md)
