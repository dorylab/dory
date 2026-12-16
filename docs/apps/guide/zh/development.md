# 本地调试

在 macOS Apple Silicon 安装支持开发包的 Dory Desktop。启动 CLI 并核对项目路径后授权。通过检查器查看请求和实际权限。只用浏览器时运行 `npm run preview`。

```bash
npm run doctor
npm run dev -- --desktop
```

Vite 热更新组件。Next.js 静态导出成功后自动重载。宿主未启动时检查渠道（`--channel beta`）并再次运行 `doctor`。修改清单需要重新授权。

相关文档 · [cli](cli.md) · [testing](testing.md)
