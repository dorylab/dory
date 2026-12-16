# 调试与测试

先用样例验证契约两端，再连接真实数据库。

在第一个终端运行 `npm run preview`。分别修改 React 标题和后端方法，检查下一次请求能看到变化，并确认编译失败时保留上一个版本。在另一终端运行以下检查。

```bash
npm test
npm run typecheck
npm run --silent check -- --json
```

从 `@getdory/app-kit/testing.mjs` 导入 `compileBackend` 编译测试应用，再用 `runBackend` 和模拟操作运行。测试越权方法、错误输入、取消和服务失败。Desktop 使用 `npm run dev -- --desktop`，真实表需要单独授权。

相关文档 · [development](development.md) · [testing](testing.md) · [backend.packaging](backend.packaging.md)
