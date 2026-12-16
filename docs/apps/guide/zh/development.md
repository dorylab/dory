# 本地调试

在 macOS Apple Silicon 安装支持开发包的 Dory Desktop。启动 CLI 并核对项目路径后授权。通过检查器查看请求和实际权限。只用浏览器时运行 `npm run preview`。

```bash
npm run doctor
npm run dev -- --desktop
```

查看请求、权限与后端诊断。清单修改后需重新授权。若 Desktop 未打开，请检查 `--channel beta` 并运行 `npm run doctor`。

相关文档 · [cli](cli.md) · [testing](testing.md)
