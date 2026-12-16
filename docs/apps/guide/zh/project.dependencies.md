# 依赖管理

使用 Node.js 24 和 npm。根目录的 `package-lock.json` 锁定前端、后端及工具依赖。数据源应用还需提交 `driver/package-lock.json`。

在项目根目录运行 `npm ci`。数据源应用再运行 `npm ci --prefix driver`。后端的纯 JavaScript 库必须能独立打包，不能依赖原生扩展和宿主 API。将平台依赖装入驱动工程。执行开发脚本前先检查依赖。

[project.quality](project.quality.md) · [datasource](datasource.md) · [packaging](packaging.md)
