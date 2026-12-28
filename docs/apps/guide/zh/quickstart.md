# 第一个 App

在空目录中使用 Node.js 24+ 和 npm。npm 发布前将首行换成 `node /path/to/kit/create.mjs my-events --template event-explorer --yes`。便携包在本机提供六个 Dory 包，其他依赖可能需要联网。

远程服务选 `remote-driver`（API v2），本地目录选 `directory-driver`（API v1）。两者都直接打开 Dory Explorer，无需创建前端工程。 [datasource](datasource.md)

```bash
npx @getdory/create-app@latest my-events --template event-explorer --locale zh --yes
cd my-events
npm run preview -- --locale zh
```

打开终端显示的地址，筛选样例事件并切换语言。修改 React 组件的标题并保存。预览时保持 CLI 运行，在另一个终端执行 `npm test` 和 `npm run check`。按 Ctrl+C 停止。

相关文档 · [development](development.md) · [testing](testing.md) · [packaging](packaging.md) · [backend](backend.md)
