# 测试与验收

Explorer 使用 `listTables`、`describeTable` 和 `scan`。要在 Work 写入，需实现精确查询 `query`，再按需提供 `insert`、`update`、`delete`。拒绝重复 ID 和过期版本，返回实际影响行数（0 或 1）。Work 负责审批和回读。测试 Work 前先保存连接，预览样例不能证明真实数据已写入。

在本地运行 Vitest 和 Testing Library。执行 Playwright 或 CI 测试时再安装 Chromium。

```bash
npm test
npm run check
npm run build
# 仅适用于自定义页面
npm run test:ui
npx playwright install chromium
npm run test:e2e
```

验证四语、两种主题、空结果、取消和撤权。保存改动后检查预览是否更新。记录失败命令和未验证的平台。

相关文档 · [packaging](packaging.md) · [permissions](permissions.md)
