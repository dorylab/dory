# React 与 Vite

在 `frontend/src/main.tsx` 挂载一次 `DoryProvider`，让它位于可编辑组件外。编辑 `frontend/src/App.tsx`，用 CSS Modules 编写样式，用 TanStack Query 管理远程数据。

在 `vite.config.ts` 配置别名和插件。浏览器、Desktop 快照及发行构建均以 `frontend` 为根目录并共用配置。每个声明的页面目录都需要 `index.html`。`frontend/public` 对外公开，禁止放入私有文件、符号链接或服务配置。

[frontend.hmr](frontend.hmr.md) · [theme](theme.md) · [i18n](i18n.md)
