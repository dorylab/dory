# 项目结构

在项目根目录运行 npm。React 页面放在 `frontend/src`。如需隔离的业务逻辑，添加 `backend/src/index.ts` 和 `shared/contract.ts`。数据源应用还有独立的 npm 工程，入口为 `driver/src/index.ts`。

远程服务选 `remote-driver`（API v2），本地目录选 `directory-driver`（API v1）。两者都直接打开 Dory Explorer，无需创建前端工程。 [datasource](datasource.md)

`dory.config.json` 选择本地工具链和样例，`dory.manifest.json` 声明页面、权限和方法。不要提交 `.dory/`。发行包只包含应用运行所需的产物。

```json
{
  "frontend": { "toolchain": "vite", "root": "frontend" },
  "backend": { "language": "typescript", "entry": "backend/src/index.ts", "contract": "shared/contract.ts" },
  "development": { "data": "fixtures/data", "services": "fixtures/services" }
}
```

[manifest](manifest.md) · [project.typescript](project.typescript.md) · [project.dependencies](project.dependencies.md)
