<p align="center">
  <img src="../public/app.png" alt="Dory" width="96" />
</p>

<h1 align="center">Dory</h1>

<p align="center"><strong>人和 AI Agent 协作的数据分析工作台</strong></p>

<p align="center"><a href="../README.md">English</a> · 简体中文 · <a href="./readme-es.md">Español</a> · <a href="./readme-jp.md">日本語</a></p>

<p align="center">
  <a href="https://sourceforge.net/projects/dorystudio/"><img src="https://b.sf-syn.com/badge_img/4073857/oss-rising-star-white?achievement=oss-rising-star" alt="SourceForge「开源新星」徽章" width="125" /></a>
  <a href="https://sourceforge.net/projects/dorystudio/"><img src="https://b.sf-syn.com/badge_img/4073857/oss-users-love-us-white" alt="SourceForge「用户喜爱」徽章" width="125" /></a>
</p>

用 Dory 作为日常 SQL 客户端，你可以浏览表结构、执行查询并将结果绘制成图表。也可以在 Work 中让 AI Agent 按团队的指标定义分析数据、生成报告。

[🌐 在线试用](https://app.getdory.dev/sign-in) · [💻 下载桌面版](https://github.com/dorylab/dory/releases) · [📦 快速开始](#快速开始) · [🔗 接入 Codex 或 Claude Code](#接入外部-agent) · [🏠 自托管](https://www.getdory.dev/docs/deploy/self-hosting)

无需注册即可试用。在登录页选择 **Try Dory without an account**（中文界面为「无需账号试用 Dory」）。

## ✨ SQL Client

在多个标签页中编写 SQL，在编辑器下方查看结果，随时保存常用查询。你还可以从报告中的图表打开对应的 SQL，在同一个编辑器里修改和重跑。

![Dory 的数据库浏览器、多标签 SQL 编辑器和查询结果](../public/actions.png)

| 工作 | 在 Dory 中可以做什么 |
| --- | --- |
| 熟悉数据库 | 浏览表、字段和数据库对象，在关系图中查看主外键和跨 schema 关联。 |
| 编写查询 | 在多个标签页中编辑 SQL，让 AI Assistant 结合当前查询和数据库结构解释、改写或修复 SQL。 |
| 分析结果 | 查看多个结果集，搜索、筛选数据，将查询结果转为图表或导出。 |
| 复用已有工作 | 查看执行历史、保存常用查询，打开 Agent 创建的 SQL 标签页和查询结果。 |

<details>
<summary>查看表结构关系图和 ClickHouse 专属功能</summary>

关系图支持搜索表、按 schema 筛选、只显示键字段，以及导出 PNG 或 SVG。

![表结构关系图中的字段和表关联](../public/schema-graph.png)

ClickHouse 用户还可以查看慢查询、错误、延迟和吞吐，按用户或数据库筛选查询活动，并管理用户、角色和集群级权限。

![ClickHouse 查询活动和延迟监控](../public/monitor-overview.png)

</details>

## 🎯 Work → 知识库 → 报告

在 **Work** 中选择内置的 **Hacker News Demo** 数据源，试着这样问 Agent。

> 在所有登上过 Hacker News 前十的帖子中，哪些域名的帖子最多？请生成一份报告，用柱状图展示排名前五的域名和各自的帖子数。

Agent 会参考 **Hacker News Rankings** 知识库里的统计口径，按域名统计进入前十的帖子数。同一篇帖子即使多次上榜，也只算一篇。

<details>
<summary>🧠 查看项目知识库里的排名口径</summary>

![Hacker News Rankings 项目中关于帖子去重和域名排名的约定](../public/readme/hn-knowledge.png)

</details>

全期报告中，GitHub 以 110 篇帖子居首，BBC 排名第五。

![按不同帖子数统计的 Hacker News 全期域名排名报告](../public/readme/hn-report.png)

**如果只看最后七天，排名会变吗？** 在报告中点击「**打开 SQL 工作区**」，将图表对应的查询范围缩小到数据集的最后七天，保留原来的去重规则，重新执行 SQL。

![在 SQL 工作区调整时间范围，查看最后七天的域名排名](../public/readme/hn-sql.png)

用新结果替换原报告中的图表，点击「**更新报告**」，确认摘要和图表一致后保存。GitHub 以 19 篇帖子继续居首，BBC 以 5 篇升至第二。

![更新后的报告显示最后七天 GitHub 排名第一，BBC 升至第二](../public/readme/hn-updated.png)

BBC 的这 5 篇帖子分别是什么？在报告里点击「**继续分析**」，就能回到 **Work**，一边看报告，一边向 Agent 追问。

<details>
<summary>查看在 Work 中继续追问的界面</summary>

![Work 左侧输入关于 BBC 帖子的追问，右侧保留当前报告](../public/readme/hn-work.png)

</details>

<a name="快速开始"></a>

## 🚀 快速开始

🍺 **macOS** 可以通过 Homebrew 安装。

```bash
brew install dorylab/dory/dory
```

**macOS 和 Windows** 也可以直接[下载安装包](https://github.com/dorylab/dory/releases)。打开 Dory，在登录页选择 **无需账号试用 Dory**，然后添加数据库连接。

连接后，可以打开 SQL 工作区执行第一条查询，也可以在 Work 中选择数据源，向 Agent 提一个你平时会用 SQL 回答的问题。如果团队对指标有特定定义，把它写入项目知识库，供分析时参考。

### 支持的数据库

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

<a name="接入外部-agent"></a>

## 🔗 接入外部 Agent

使用 Codex CLI、Claude Code 或其他支持 MCP 的客户端时，可以让 Agent 使用 Dory 已配置的连接，探索表结构、读取已保存查询、执行只读 SQL，并把查询留在桌面工作区供你打开。

1. 在 Dory 桌面端打开 **设置 → MCP**，打开 **启用** 开关。
2. 复制界面显示的本地 MCP 地址。以下命令使用默认地址。
3. 选择你使用的客户端，运行对应命令。

**Codex CLI**

```bash
codex mcp add dory --url http://127.0.0.1:3318/api/mcp
codex mcp list
```

**Claude Code**

```bash
claude mcp add --transport http dory http://127.0.0.1:3318/api/mcp
claude mcp list
```

连接后可以试着问：「列出 Dory 中可用的数据库连接，让我选一个，然后帮我看看里面有哪些表。」

**🧩 可选：安装 Dory Agent Skill。** Skill 为 Agent 提供使用 Dory 工具的指引。实际查询数据库仍需配置 MCP 连接。

```bash
npx skills add https://github.com/dorylab/skills --skill dory
```

独立 CLI、无界面运行和已有 Web 部署的桥接方式，见 [MCP 指南](./mcp.md)和 [CLI 文档](../packages/cli/README.md)。

## 开发 Dory App

[使用 Agent 开发](./apps/guide/zh/agent.md) · [第一个 App](./apps/guide/zh/quickstart.md) · [SDK 和开发指南](./apps/guide/zh/index.md)

## ⚙️ 自托管与数据存储

桌面端将 SQL 标签页、已保存查询等工作区数据保存在本机。通过 Docker Compose 自托管时，工作区数据保存在部署的 PostgreSQL 中。AI 请求由工作区或部署配置的模型服务商处理。

在仓库根目录复制配置文件，填写自己的密钥和密码后启动服务。

```bash
cp docker-compose.env.example .env
# 编辑 .env，替换密钥和密码占位值
docker compose up -d
```

支持 OpenAI、Anthropic、Google Gemini、Qwen、xAI 和兼容 OpenAI API 的服务，可通过 `DORY_AI_PROVIDER` 选择。完整部署步骤和环境配置见[自托管文档](https://www.getdory.dev/docs/deploy/self-hosting)。

## 🤝 项目与社区

[官网](https://www.getdory.dev) · [GitHub 知识库连接器](./github-knowledge-connector.md) · [🗺️ 路线图](../ROADMAP.md) · [讨论区](https://github.com/dorylab/dory/discussions) · [贡献指南](./contributing.md)

📄 Dory 采用 [Apache-2.0 许可证](../LICENSE)开源。
