# 数据源应用

远程服务选 `remote-driver`（API v2），本地目录选 `directory-driver`（API v1）。两者都直接打开 Dory Explorer，无需创建前端工程。

使用 Node.js 24+、开发包 1.1.0+ 和支持此入口的宿主（0.44.0+）。兼容宿主正式发布前，请用开发构建验证安装。如需自定义页面，选 `local-notes` 或 `blank-datasource`。

```bash
npx @getdory/create-app@1.2.0 my-db --template remote-driver --locale zh --yes
cd my-db
npm test
npm run check
npm run package
```

使用开发包 1.2.0 和 Dory 0.45.0 及以上版本时，可用 `orders-example` 模板练习让 Work、Chart 和 Report 共用查询结果。在声明的只读方法中返回 `tableResult` 或 `tableResultPage`，通过 `describeMetadata` 返回 `tableMetadata` 供 Knowledge 使用。请明确标记部分结果和采样字段。只为可安全重复执行的只读查询开启手动刷新。

把示例 `items` 的存储操作换成数据库客户端调用。在 `dory.manifest.json` 声明字段、能力和方法。在 `driver/src/index.ts` 中使用 `@getdory/app-protocol/driver` 的 `defineDriver`，将 `manifest.driver` 传给 `features`。实现 `open`，返回数据库操作与 `close`。默认连接测试会打开再关闭客户端。传递取消信号，只读账号仅开放读取能力。

Explorer 使用 `listTables`、`describeTable` 和 `scan`。要在 Work 写入，需实现精确查询 `query`，再按需提供 `insert`、`update`、`delete`。拒绝重复 ID 和过期版本，返回实际影响行数（0 或 1）。Work 负责审批和回读。测试 Work 前先保存连接，预览样例不能证明真实数据已写入。

即使使用浏览器预览，CLI 也以本机用户权限执行驱动。目录参数不提供进程沙箱。仅运行可信项目，默认使用样例。获得授权后才运行 `npm run dev -- --desktop --directory /path/to/test-copy`。

相关文档 · [api.driver](api.driver.md) · [api.catalog](api.catalog.md) · [api.data](api.data.md)
