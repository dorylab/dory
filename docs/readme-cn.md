<p align="center">
  <img src="../public/app.png" alt="Dory 标志" width="120" />
</p>

<h1 align="center">Dory</h1>

<p align="center">
  <a href="https://sourceforge.net/projects/dorystudio/">
    <img src="https://b.sf-syn.com/badge_img/4073857/oss-rising-star-white?achievement=oss-rising-star" alt="SourceForge Rising Star Award" width="125" />
  </a>
  <a href="https://sourceforge.net/projects/dorystudio/">
    <img src="https://b.sf-syn.com/badge_img/4073857/oss-users-love-us-white" alt="SourceForge Users Love Us Award" width="125" />
  </a>
</p>

<p align="center">
  <a href="../README.md">English</a> ·
  <a href="./readme-cn.md">简体中文</a> ·
  <a href="./readme-es.md">Español</a> ·
  <a href="./readme-jp.md">日本語</a>
</p>

**Dory 是人和 AI Agent 协作的数据分析工作台。**

<p align="center">
  <a href="#使用-homebrew-安装-macos-版本"><b>🍺 通过 Homebrew 安装</b></a> ·
  <a href="https://github.com/dorylab/dory/releases"><b>🍎 下载 macOS 版</b></a> ·
  <a href="https://github.com/dorylab/dory/releases"><b>下载 Windows 版</b></a> ·
  <a href="#快速开始"><b>📦 快速开始</b></a> ·
  <a href="https://www.getdory.dev/docs/deploy/self-hosting"><b>🏠 自托管</b></a> ·
  <a href="./mcp.md"><b>MCP 指南</b></a> ·
  <a href="./github-knowledge-connector.md"><b>GitHub 知识库连接器</b></a> ·
  <a href="./contributing.md"><b>🤝 参与贡献</b></a> ·
  <a href="https://github.com/dorylab/dory"><b>⭐ 在 GitHub 上加星</b></a>
</p>

无需注册即可试用。在登录页选择 **无需账号试用 Dory**。

![Dory SQL IDE 中的数据表、SQL 编辑器和查询结果](../public/actions.png)

你可以在 Dory 里写 SQL、探索数据库和查看结果，也可以让 Agent 参考团队的指标定义和已验证的 SQL，先完成一轮分析。

看到报告里值得追问的结论时，你可以从图表打开对应的 SQL 和结果，在熟悉的编辑器里调整统计口径、重跑查询，再把新结果更新到同一份报告。

你可以把 Dory 当作日常 SQL 客户端使用，也可以把它作为 Claude Code、Codex CLI 和其他 MCP 兼容 Agent 的数据库执行层。

## 为什么是 Dory？

AI Agent 已经可以写 SQL、查看 schema、回答数据分析问题。但真实的数据工作不能只停留在聊天输出里。

团队仍然需要：

- 看到实际执行过的 SQL
- 检查真实结果集
- 修正错误查询
- 把结果转成图表或导出
- 保留多步上下文
- 在真正的 SQL 工作区里继续工作

Dory 就是为这个流程构建的。

## Dory 如何工作？

Dory 把同一套数据库能力同时提供给 UI 和 Agent：

- 人把 Dory 当作 SQL 客户端使用：写 SQL、浏览 schema、执行查询、过滤结果、创建图表、保存查询。
- Agent 通过 MCP 使用 Dory：列出连接、探索 schema、执行只读 SQL、创建标签页，并组织数据库工作。
- Agent 生成的内容保存在可编辑的工作区里，人可以打开对应的查询和结果，接着分析。

在 Hacker News Rankings 知识库中，团队约定按不同帖子数为域名排名。同一篇帖子多次进入前十，只计一次。

![Hacker News Rankings 知识库中的榜单统计口径](../public/readme/hn-knowledge.png)

从报告里点击「继续分析」，就能在 Work 中一边看图表，一边追问。比如，BBC 在最后一周升到第二名，这七天里究竟是哪几篇帖子进入了前十？

![Work 左侧正在输入关于 BBC 帖子的追问，右侧显示 Hacker News 最后一周的域名排名报告](../public/readme/hn-work.png)

<details>
<summary>查看示例：从 Hacker News 报告打开 SQL，再更新报告</summary>

Agent 根据全部快照生成域名排名报告。要看最近一周的排名，可以打开图表对应的 SQL，把统计范围改为数据集的最后七天。重跑后，GitHub 仍以 19 篇居首，BBC 以 5 篇从全期第五升至当周第二。

![按全部快照统计的 Hacker News 域名排名报告](../public/readme/hn-report.png)

![在 SQL 编辑器中将统计范围改为最后七天并查看查询结果](../public/readme/hn-sql.png)

![同一份报告中的图表已更新为最后七天的排名](../public/readme/hn-updated.png)

</details>

## Dory vs 普通数据库 MCP Server

| 能力 | 普通数据库 MCP Server | Dory |
| --- | ---: | ---: |
| Agent 执行 SQL | ✅ 支持 | ✅ 支持 |
| 探索 schema | ✅ 支持 | ✅ 支持 |
| 可编辑 SQL 标签页 | ❌ 不支持 | ✅ 支持 |
| 持久结果集 | ❌ 不支持 | ✅ 支持 |
| 图表和过滤器 | ❌ 不支持 | ✅ 支持 |
| 人工 review 流程 | 有限 | ✅ 支持 |
| 已保存查询和工作区上下文 | 有限 | ✅ 支持 |
| 可作为日常 SQL 客户端 | ❌ 不支持 | ✅ 支持 |

## ✨ 核心能力

### 可编辑的 Agent 工作区

Agent 的数据库工作不应该消失在聊天记录里。

- 打开 Agent 创建的 SQL 标签页
- 检查 SQL、结果集、过滤器、图表和已保存上下文
- 修改生成的 SQL，并由人重新执行
- 从同一个工作区继续 Agent Run，而不是从零开始

### 面向 Claude Code / Codex CLI 的 Desktop MCP

Dory 桌面端提供本地 MCP endpoint，外部 Agent 可以使用你的 Dory 数据库连接，而不需要手动复制 token。

- 支持 Claude Code、Codex CLI 和其他 MCP 兼容客户端
- 使用 Dory 的连接列表、schema 探索、已保存查询和只读 SQL 执行能力
- Desktop MCP 授权由 Dory 自动管理，不把 token 操作暴露给普通用户

### 面向人的 SQL 工作区

- 多标签 SQL 编辑器，支持多个结果集
- Schema 浏览器，可查看表、字段和数据库对象
- 已保存查询，方便复用分析
- 内置查询执行历史和工作区上下文

### 表结构关系图

通过交互式关系图了解陌生数据库的表结构。

- 查看主键、外键和跨 schema 的表关系。
- 搜索表、按 schema 筛选，并在全部字段和仅显示键之间切换。
- 自动排列关系图、缩放至适合窗口的大小，或从图中打开数据表。
- 将完整的关系图导出为 PNG 或 SVG。

![表结构关系图展示数据库中的表、字段和关联](../public/schema-graph.png)

### 结果集、过滤器和图表

- 在表格视图中检查真实结果集
- 过滤、搜索和 review 返回数据
- 直接在工作区中把查询结果转成图表
- 让结果集始终保留和 SQL 的关系

### 理解 schema 的 AI Assistant

Dory 的 AI Assistant 会结合真实数据库 schema 和当前查询上下文工作。

- 用自然语言生成 SQL
- 在当前标签页中改写、修复和解释 SQL
- 使用当前数据库 schema 和查询上下文
- 让 AI 能力留在真实 SQL 工作区里

### 已保存查询和可复用上下文

- 保存有价值的 SQL
- 按连接和工作区组织查询工作
- 让人和 Agent 可以基于之前的数据库工作继续推进
- 保留超过单次聊天回复的上下文

### 多数据库支持

Dory 是多数据库 SQL 客户端，支持广泛的数据库驱动，并在部分数据库上提供更深入的能力。

| 数据库 | 状态 |
| --- | --- |
| <img src="../apps/web/public/images/logos/clickhouse.svg" alt="" width="18" height="18" /> ClickHouse | ✅ 深度集成 |
| <img src="../apps/web/public/images/logos/postgresql.svg" alt="" width="18" height="18" /> PostgreSQL | ✅ 支持 |
| <img src="../apps/web/public/images/logos/neon.svg" alt="" width="18" height="18" /> Neon | ✅ 支持 |
| <img src="../apps/web/public/images/logos/supabase.svg" alt="" width="18" height="18" /> Supabase | ✅ 支持 |
| <img src="../apps/web/public/images/logos/cloudflare.svg" alt="" width="18" height="18" /> Cloudflare D1 | ✅ 支持 |
| <img src="../apps/web/public/images/logos/mysql.svg" alt="" width="18" height="18" /> MySQL | ✅ 支持 |
| <img src="../apps/web/public/images/logos/mariadb.svg" alt="" width="18" height="18" /> MariaDB | ✅ 支持 |
| <img src="../apps/web/public/images/logos/sqlite.svg" alt="" width="18" height="18" /> SQLite | ✅ 支持 |
| <img src="../apps/web/public/images/logos/duckdb.svg" alt="" width="18" height="18" /> DuckDB | ✅ 支持 |
| <img src="../apps/web/public/images/logos/sqlserver.svg" alt="" width="18" height="18" /> SQL Server | ✅ 支持 |
| <img src="../apps/web/public/images/logos/oracle.svg" alt="" width="18" height="18" /> Oracle | ✅ 支持 |
| <img src="../apps/web/public/images/logos/snowflake.svg" alt="" width="18" height="18" /> Snowflake | ✅ 支持 |

### ClickHouse 深度集成

Dory 为需要更强运维能力的 ClickHouse 团队提供原生操作界面。

- 查询监控：慢查询、错误、活跃用户、延迟和吞吐
- 按用户、数据库、查询类型和时间范围多维过滤
- 用户和角色管理，不需要手写所有 `GRANT` 或 `CREATE USER`
- 支持 On Cluster 的集群级权限操作

![ClickHouse 监控面板展示查询活动和延迟](../public/monitor-overview.png)

<a name="快速开始"></a>

## 🚀 快速开始

### 使用 Homebrew 安装 macOS 版本

```bash
brew install dorylab/dory/dory
```

### 使用 Docker 运行

安装 Docker 后，运行以下命令启动 Dory Web。

```bash
docker run -d --name dory \
  -p 3000:3000 \
  -e DS_SECRET_KEY="$(openssl rand -base64 32 | tr -d '\n')" \
  -e BETTER_AUTH_SECRET="$(openssl rand -hex 32)" \
  -e BETTER_AUTH_URL="http://localhost:3000" \
  -e DORY_AI_PROVIDER=openai \
  -e DORY_AI_MODEL=gpt-4o-mini \
  -e DORY_AI_API_KEY=your_api_key_here \
  -e DORY_AI_URL=https://api.openai.com/v1 \
  -e NEXT_PUBLIC_REQUIRE_EMAIL_VERIFICATION=false \
  -e DORY_INIT_USER_EMAIL=admin@getdory.dev \
  -e DORY_INIT_USER_PASSWORD=admin \
  dorylab/dory:latest
```

默认管理员账号：

`Username: admin@getdory.dev`

`Password: admin`

通过 `DORY_INIT_USER_EMAIL` 和 `DORY_INIT_USER_PASSWORD` 设置初始管理员账号。要启用邮件验证，请设置 `NEXT_PUBLIC_REQUIRE_EMAIL_VERIFICATION=true`，并配置 `RESEND_API_KEY` 和已验证的发件地址 `EMAIL_FROM`。

### Docker Compose 自托管

通过 Docker Compose 自托管时，Dory 使用独立的 PostgreSQL 实例及持久化存储卷。

```bash
cp docker-compose.env.example .env
# 编辑 .env 并替换所有占位 secret/password。
docker compose up -d
```

完整自托管文档见：[Self-Hosting Documentation](https://www.getdory.dev/docs/deploy/self-hosting)。

## 🧩 Dory Agent Skill

可以在 Codex、ChatGPT、Claude 或其他支持 Agent Skills 的客户端中安装 Dory skill。

```bash
npx skills add https://github.com/dorylab/skills --skill dory
```

这个 skill 指导 Agent 何时使用 Dory、如何调用 MCP 工具，以及如何把 SQL、结果集和分析结论留在可编辑的工作区。要查询实际数据库，还需要单独配置 MCP。

## 🔗 Dory CLI 和 MCP

### Desktop MCP

Dory 桌面端包含本地 MCP 支持，Agent 客户端可以使用你的 Dory 连接，而不需要手动复制 API token。

完整 MCP 教程见：[Dory MCP Guide](./mcp.md)。其中包括：

- Desktop MCP：在 Dory 桌面端开启本地 HTTP endpoint，由 Dory 自动管理授权。
- CLI MCP：通过 `@getdory/cli` 使用 standalone stdio 或 headless HTTP runtime。
- Hosted bridge：通过 `mcp login` 和 `mcp bridge` 连接已有 Dory Web 部署。

启用 Desktop MCP：

1. 打开 Dory 桌面端。
2. 进入 **Settings → Agent Access**。
3. 打开 **Enable**。
4. 把界面中显示的本地 endpoint 添加到 MCP 客户端。

默认 Desktop MCP 地址：

```text
http://127.0.0.1:3318/api/mcp
```

Codex CLI：

```bash
codex mcp add dory --url http://127.0.0.1:3318/api/mcp
codex mcp list
```

Claude Code：

```bash
claude mcp add --transport http dory http://127.0.0.1:3318/api/mcp
claude mcp list
```

Dory 会自动管理 Desktop MCP grant。本地 MCP endpoint 可以列出连接、查看 schema、读取已保存查询、预览表、执行只读 SQL，并为连接的数据库构建分析上下文。

非 Desktop 或 headless 场景请使用 [`@getdory/cli`](../packages/cli/README.md)，并参考 [Dory MCP Guide](./mcp.md)。

### CLI、无界面运行和 Web 桥接

通过 `@getdory/cli` 运行 MCP 或直接调用 Dory Actions。CLI 可以用 stdio 或 HTTP 启动独立的 MCP 服务，通过 `--data desktop` 使用桌面端数据，也可以桥接已有的 Dory Web 部署。

当 MCP 客户端和 Dory 在同一台机器上运行时，可以使用 stdio。

```bash
codex mcp add dory -- npx -y @getdory/cli mcp serve --stdio --data standalone
codex mcp list
```

```bash
claude mcp add dory -- npx -y @getdory/cli mcp serve --stdio --data standalone
claude mcp list
```

需要持续运行本地 HTTP 服务时，先生成 token，再启动服务。

```bash
npx -y @getdory/cli mcp token create --data standalone --name "local-http"

export DORY_MCP_TOKEN="dory_mcp_..."

npx -y @getdory/cli mcp serve \
  --http \
  --host 127.0.0.1 \
  --port 3318 \
  --token "$DORY_MCP_TOKEN" \
  --data standalone
```

将 Codex CLI 连接到这个 HTTP 服务。

```bash
codex mcp add \
  --url http://127.0.0.1:3318/api/mcp \
  --bearer-token-env-var DORY_MCP_TOKEN \
  dory
```

将 Claude Code 连接到这个 HTTP 服务。

```bash
claude mcp add \
  --transport http \
  dory \
  http://127.0.0.1:3318/api/mcp \
  --header "Authorization: Bearer $DORY_MCP_TOKEN"
```

通过桥接连接到已有的 Dory Web 部署。

```bash
npx -y @getdory/cli mcp login --url https://your-dory-host
codex mcp add dory-hosted -- npx -y @getdory/cli mcp bridge --url https://your-dory-host
claude mcp add dory-hosted -- npx -y @getdory/cli mcp bridge --url https://your-dory-host
```

无界面运行和存储选项见 [CLI 指南](../packages/cli/README.md)。也可以使用独立的 [MCP 桥接包](../packages/mcp/README.md)。

## 🧠 支持的 AI Provider

Dory 使用可插拔的 AI Provider 架构。你可以通过环境变量切换模型供应商，不需要改代码。

| Provider | Env `DORY_AI_PROVIDER` | 说明 |
| --- | --- | --- |
| OpenAI | `openai` | 默认 provider，使用 OpenAI 官方 API |
| OpenAI-Compatible | `openai-compatible` | 任何兼容 OpenAI API 的服务 |
| Anthropic | `anthropic` | Anthropic 官方 Claude 模型 |
| Google | `google` | Google Gemini 模型 |
| Qwen (Alibaba) | `qwen` | 通过 DashScope OpenAI-compatible endpoint 使用 Qwen |
| xAI | `xai` | xAI Grok 模型 |

## 🗺️ Roadmap

- [Dory Roadmap](../ROADMAP.md)
- [GitHub Discussion #35](https://github.com/dorylab/dory/discussions/35)

## ⚙️ 技术栈

- Next.js + React + Tailwind
- Drizzle ORM
- 通过 AI SDK 接入多个模型
- PGlite
- Resend
- shadcn/ui
- Monaco Editor

## 🎯 适合谁使用？

- 数据工程师
- 数据分析师
- 数据库平台团队
- 需要数据库执行层的 Agent 开发者
- ClickHouse 运维团队

## 数据存储

Dory 桌面端把 SQL 标签页、已保存查询等工作区数据存储在本机。通过 Docker Compose 自托管时，工作区数据保存在部署中的 PostgreSQL 数据库。AI 请求由工作区或部署所配置的模型服务商处理。

## 📄 License

Dory 采用 [Apache-2.0 许可证](../LICENSE)开源。
