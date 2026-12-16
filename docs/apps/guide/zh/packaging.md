# 本地打包

在 `dist` 中生成未签名的审核产物。对照 `catalog-entry.json` 检查 `.doryapp` 的大小和 SHA-256，排除用户数据及密钥。开发预览独立于安装流程。

```bash
npm run package
ls dist
```

连接应用可同时面向 Desktop 和 Web。Web 路径包含应用 ID 和版本。原生驱动需按目标系统及架构构建。保留项目内处理原生依赖的打包脚本。

相关文档 · [publishing](publishing.md) · [testing](testing.md)
