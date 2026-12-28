# Dory Explorer 数据源驱动

[English](README.md) · 简体中文 · [日本語](README.ja.md) · [Español](README.es.md)

需要 Node.js 24+ 和 Dory 0.44.0+。若跳过安装，请运行 `npm install`。用 `npm run preview -- --locale zh` 在浏览器只读预览样例，或用 `npm run dev` 在受支持的 Dory Desktop 中打开原生 Explorer。按 Ctrl+C 停止。运行 `npm run docs -- api.driver --locale zh` 查看本地文档。

## 替换示例

查看 `dory.manifest.json` 中的 `apiVersion` 确认连接方式。

- **API v2** 的 `endpoint` 为 HTTP 服务地址。示例用 `GET /items` 读取 JSON 数组，用 `POST /items` 提交单条 JSON 对象，新增成功返回 201，重复返回 409。预览使用内存数据，测试会启动本地临时服务。
- **API v1** 使用独立目录，每条记录一个 JSON 文件。例如 `apple.json` 包含 `{"id":"apple","name":"Apple"}`。预览读取 `fixtures/data/`，测试使用临时副本。

在 `driver/src/index.ts` 中替换数据库客户端，在 `driver/src/items.ts` 中实现数据库操作。用 `npm install --prefix driver <client>` 安装驱动依赖。在清单中统一声明连接字段和能力，保留分页、字段校验和取消处理。宿主提供连接界面、Explorer、Work 写入审批和回读验证。打包工具会自动生成兼容格式需要的无脚本 HTML 入口。

可在专用测试连接中，让 Work 查询 `items` 表，再申请新增 ID 为 `orange`、名称为 `Orange` 的记录。核对审批卡片后批准，再按 ID 查询并检查最终提示。

## 检查与发布

```sh
npm run typecheck && npm run lint && npm run format:check
npm test && npm run check && npm run build && npm run package
```

检查 `dist/`，提交两份锁文件。在 `dory.manifest.json` 中将 `local.*` 应用 ID 和 `local` 发布者替换为正式值，设置唯一的 `driver.id`。保持 `package.json` 中的版本与清单一致，并填写 1–1000 字符的 description。到 GitHub 在 `main` 上运行 **Verify and package**，勾选 **publish**。工作流为三个目标构建并生成来源证明。首次将发布附件中的清单和登记 JSON 提交给 App Center 审核，通过后兼容版本自动签名发布。权限或发布来源等变更需要重新审核。签名私钥由发布端保管。
