# 打包并分发全栈应用

前端、可选后端和可选原生驱动在同一个版本的安装包中分发。

固定依赖并提交锁文件。在项目根目录执行以下命令，核对每个平台的校验值和目录条目。

```bash
npm run build
npm run --silent package -- --target all --json
```

仅 `frontend/out` 对页面公开。检查包内的 `backend/index.js` 和 `backend/contract.json`。连接应用一次构建两端，驱动分别在 macOS arm64 和 Linux x64 或 arm64 上构建。App Center 要求审核签名目录及支持后端清单的宿主。签名密钥保存在应用之外。

相关文档 · [packaging](packaging.md) · [publishing](publishing.md) · [backend.permissions](backend.permissions.md)
