# 数据源应用

从 `local-notes` 开始。编辑 `driver/src/index.ts`，清单写构建产物 `driver/index.cjs`。`hello` 返回 `protocolVersion: 1`、能力和方法。针对每条连接实现 `test`、`open`、`capabilities`、读取和 `close`。

即使使用浏览器预览，CLI 也以本机用户权限执行驱动。目录参数不提供进程沙箱。仅运行可信项目，默认使用样例。获得授权后才运行 `npm run dev -- --desktop --directory /path/to/test-copy`。

相关文档 · [api.driver](api.driver.md) · [api.catalog](api.catalog.md) · [api.data](api.data.md)
