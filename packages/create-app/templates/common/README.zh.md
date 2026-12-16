# 你的 Dory App

[English](README.md) · 简体中文 · [日本語](README.ja.md) · [Español](README.es.md)

使用 Node.js 24 或更高版本和 npm。创建时若跳过依赖安装，请运行 `npm install`。首次安装可能需要联网，安装后可以离线查看文档。

```sh
npm run docs -- quickstart --locale zh
npm run preview -- --locale zh
```

保持终端运行。修改 `frontend/src/App.tsx` 中的中文标题并保存，即可看到组件热更新。通过浏览器工具栏切换语言，按 Ctrl+C 停止预览。

## 用 Agent 开发

> 请阅读 AGENTS.md，用样例数据启动应用。帮我实现【功能需求】，在预览中验证交互并完成本地打包。请提供预览地址、测试结果和安装包路径。

未安装 Skill 时也可以直接使用项目指南。运行 `npm run docs -- api.data --locale zh` 查看 API。Agent 可以通过 `npm run --silent docs -- agent --locale zh --json` 读取结构化说明。

## 在 Dory 中调试

在搭载 Apple Silicon 的 Mac 上运行 `npm run dev -- --desktop`，然后在 Dory Desktop 中批准该项目。在开发工具栏查看请求、错误和权限。如果未能启动，请运行 `npm run doctor`。修改清单后可能需要重新授权。

查看 `dory.manifest.json` 中的 `type`。只声明必需权限，并检查实际授权。请勿在 App 中保存凭据。

- **connection** 为现有连接添加工具。在事件浏览器中搜索 `timeout` 查看样例事件。浏览器预览只使用样例数据。使用真实数据时，请在 Desktop 中单独授权一个连接、一张表并确认字段映射。使用 `useViewQuery()` 读取临时只读视图。
- **datasource** 在本地以当前系统用户的权限运行 `driver/src/index.ts`，浏览器预览也会启动该驱动。请先检查代码。模板读取 `fixtures/data/notes.json`。仅在目录已明确授权时才使用 `npm run dev -- --desktop --directory /absolute/path`。把驱动依赖和锁文件放在 `driver/`，通过 SDK 读取记录。

## 测试与打包

依次运行 `npm run typecheck`、`npm test`、`npm run check`、`npm run build` 和 `npm run package`。在 `dist/` 中检查未签名的审核包和校验值。连接型 App 一次生成 Desktop 和两个 Linux 目标包。数据源型 App 默认构建当前平台包，可通过 GitHub Actions 分别构建 macOS arm64 和 Linux x64/arm64 版本。

提交前请设置唯一的发布者和应用 ID。上架 App Center 需要官方审核与签名。

## 可选的 TypeScript 后端

在纯前端项目运行一次 `npx dory-app add backend --language typescript`。修改 `shared/contract.ts` 中的 Zod 契约后执行 `npm run generate`，前端从 `@dory/generated` 导入 `BackendMethods` 类型。在 `backend/src/index.ts` 中实现方法，通过 `ctx` 访问宿主。模拟服务放在 `fixtures/services/`。每个方法仅声明必需权限。

执行 `npm run lint`、`npm run format:check` 和 `npm run test:ui`。首次验证预览时用 `npx playwright install chromium` 安装浏览器，再运行 `npm run test:e2e`。
