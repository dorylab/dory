# 使用 Agent 开发

替换括号内的需求后交给编程 Agent。例如，按状态码筛选 ClickHouse API 日志，并展开单条记录。

```text
帮我开发一个 Dory App，用于【描述需求】。请使用 dory-app-dev Skill 或项目内的 AGENTS.md，新增数据源选 remote-driver 或 directory-driver 并使用内置 Explorer，自定义页面才需要开发四语界面。用样例数据预览、测试并在本地打包。交付预览、运行命令、检查结果和产物路径。访问真实数据、签名或发布前请单独征得授权。 按需添加隔离的 TypeScript 后端，使用模拟服务，外发数据前先征得授权。
```

正式发布后用以下命令安装开发 Skill。预发布阶段请使用开发包内的 `skills/dory-app-dev` 目录或项目中的 `AGENTS.md`。

```bash
npx skills add dorylab/skills --skill dory-app-dev
```

Codex 用户可执行 `codex plugin marketplace add dorylab/skills` 并选择 Dory App Developer。检查改动、操作预览并核对测试结果。提示词中不要包含凭据。

相关文档 · [quickstart](quickstart.md) · [examples](examples.md) · [cli](cli.md) · [testing](testing.md) · [backend](backend.md)
