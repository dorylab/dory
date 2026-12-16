# 运行时兼容性

将 TypeScript 和纯 JavaScript 依赖打包，在隔离的 QuickJS 中执行。

每次调用使用独立内存。通过 `ctx` 访问宿主服务和持久化存储。不能使用 Node 内置模块、全局 fetch、环境变量、原生模块、动态导入或本地文件。原生数据访问放在经审核的驱动中。

```bash
npm run --silent check -- --json
```

JS 堆上限 64 MiB，输入 1 MiB，输出 4 MiB，每次最多 32 次宿主操作。普通请求超时 30 秒，流式请求最长 120 秒，空闲上限 30 秒。大数据请分页。由界面按需调用，不提供常驻任务服务。

相关文档 · [backend.queries](backend.queries.md) · [backend.storage](backend.storage.md) · [backend.testing](backend.testing.md)
