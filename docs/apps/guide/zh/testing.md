# 测试与验收

在本地运行 Vitest 和 Testing Library。执行 Playwright 或 CI 测试时再安装 Chromium。

```bash
npm test
npm run test:ui
npx playwright install chromium
npm run test:e2e
npm run check
npm run build
```

验证四语、两种主题、空结果、取消和撤权。保存改动后检查预览是否更新。记录失败命令和未验证的平台。

相关文档 · [packaging](packaging.md) · [permissions](permissions.md)
