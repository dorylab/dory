<p align="center">
  <img src="./public/app.png" alt="Dory logo" width="120" />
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
  <a href="./README.md">English</a> ·
  <a href="./docs/readme-cn.md">简体中文</a> ·
  <a href="./docs/readme-es.md">Español</a> ·
  <a href="./docs/readme-jp.md">日本語</a>
</p>

**Dory is a data analysis workspace where people and AI agents work together.**

<p align="center">
  <a href="#install-on-macos-with-homebrew"><b>🍺 Install via Homebrew</b></a> ·
  <a href="https://github.com/dorylab/dory/releases"><b>🍎 Download for macOS</b></a> ·
  <a href="https://github.com/dorylab/dory/releases"><b>Download for Windows</b></a> ·
  <a href="#quick-start"><b>📦 Quick start</b></a> ·
  <a href="https://www.getdory.dev/docs/deploy/self-hosting"><b>🏠 Self-hosting</b></a> ·
  <a href="./docs/mcp.md"><b>MCP guide</b></a> ·
  <a href="./docs/github-knowledge-connector.md"><b>GitHub Knowledge Connector</b></a> ·
  <a href="./docs/contributing.md"><b>🤝 Contributing</b></a> ·
  <a href="https://github.com/dorylab/dory"><b>⭐ Star on GitHub</b></a>
</p>

You can try Dory without signing up. On the sign-in screen, select **Try Dory without an account**.

![Dory SQL IDE with database tables, the SQL editor, and query results](./public/actions.png)

Use Dory to write SQL, explore databases, and inspect results. You can also ask an agent to investigate a question using your team’s metric definitions and verified queries.

When a finding in a report raises another question, open the SQL and results behind the chart. Adjust how the metric is calculated, rerun the query in the editor, and update the same report with your results.

Use Dory as your everyday SQL client or as the database execution layer for Claude Code, Codex CLI, and other MCP-compatible agents.

## Why Dory?

AI agents can write SQL, inspect schemas, and answer questions about data. Teams can follow up on those answers in Dory.

- See exactly which SQL ran.
- Inspect the result sets.
- Correct a query.
- Chart or export the results.
- Keep the context from one step to the next.
- Continue the investigation in a SQL workspace.

Dory keeps the queries, results, and working context together for this workflow.

## How Dory works

Dory makes the same database capabilities available through its interface and to agents through MCP.

- In the SQL client, you can browse schemas, write and run queries, filter results, create charts, and save queries.
- Agents can list connections, explore schemas, run read-only SQL, create tabs, and organize their work through MCP.
- An agent’s queries and results stay in an editable workspace that you can open and continue working in.

The **Hacker News Rankings** knowledge base defines how to rank domains by the number of distinct posts that reached the top ten. A post counts once per domain, even if it appears in the top ten in several snapshots.

![The Hacker News Rankings knowledge base showing how the rankings are calculated](./public/readme/hn-knowledge.png)

Select **Continue analysis** in a report to ask a follow-up question in Work while keeping the chart in view. For example, BBC moved into second place in the final week. Which BBC posts made the top ten during those seven days?

![Work with a follow-up question about BBC posts being drafted on the left and the final-week Hacker News domain ranking report on the right](./public/readme/hn-work.png)

<details>
<summary>See how to open a Hacker News chart’s SQL and update the report</summary>

The agent creates a report ranking domains across all snapshots. To see whether the same domains led in the final week, open the chart’s SQL, limit the query to the last seven days in the dataset, and rerun it. GitHub still leads with 19 distinct posts. BBC ranks second with 5, up from fifth across the full period.

![Hacker News report ranking domains across all snapshots](./public/readme/hn-report.png)

![SQL editor showing the final-seven-day filter and the resulting domain rankings](./public/readme/hn-sql.png)

![The same report with its chart updated to show the final week’s rankings](./public/readme/hn-updated.png)

</details>

## Dory vs. a plain database MCP server

| Capability | Plain database MCP server | Dory |
| --- | ---: | ---: |
| Agents can run SQL | ✅ Yes | ✅ Yes |
| Schema exploration | ✅ Yes | ✅ Yes |
| Editable SQL tabs | ❌ No | ✅ Yes |
| Persistent result sets | ❌ No | ✅ Yes |
| Charts and filters | ❌ No | ✅ Yes |
| Human review workflow | Limited | ✅ Yes |
| Saved queries and workspace context | Limited | ✅ Yes |
| Everyday SQL client | ❌ No | ✅ Yes |

## ✨ Key features

### Editable agent workspaces

An agent’s database work stays accessible after the chat ends.

- Open SQL tabs created by an agent.
- Inspect the SQL, result sets, filters, charts, and saved context.
- Edit generated SQL and rerun it yourself.
- Resume an Agent Run from the same workspace.

### Desktop MCP for Claude Code and Codex CLI

Dory Desktop provides a local MCP endpoint that lets external agents use your existing database connections.

- Connect Claude Code, Codex CLI, and other MCP-compatible clients.
- List connections, explore schemas, read saved queries, and run read-only SQL.
- Dory manages authorization for the desktop endpoint automatically.

### SQL workspace for everyday use

- Write SQL across multiple editor tabs and inspect multiple result sets.
- Browse tables, columns, and other database objects in the schema browser.
- Save queries to reuse in future analyses.
- Review query execution history and retain your workspace context.

### Schema Explorer

Explore unfamiliar databases with an interactive map of tables and their relationships.

- See primary keys, foreign keys, and relationships across schemas.
- Search for tables, filter by schema, and switch between all columns and keys only.
- Arrange the graph automatically, fit it to the window, or open a table from the graph.
- Export the full schema graph as PNG or SVG.

![Schema diagram showing database tables, columns, and relationships](./public/schema-graph.png)

### Result sets, filters, and charts

- Inspect query results in a table.
- Filter and search the returned rows.
- Turn query results into charts in the workspace.
- Keep each result set linked to the SQL that produced it.

### Schema-aware AI assistant

The built-in assistant uses your database schema and the query in your active tab.

- Generate SQL from a question in plain language.
- Rewrite, fix, or explain SQL in the current tab.
- Use the current schema and query as context for suggestions.
- Work with the assistant directly in the SQL workspace.

### Saved queries and reusable context

- Save useful SQL.
- Organize queries by connection and workspace.
- Let people and agents build on previous investigations.
- Keep the context you need for follow-up questions after the chat ends.

### Supported databases

Dory works with a range of database drivers and offers additional tools for specific databases.

| Database | Status |
| --- | --- |
| <img src="./apps/web/public/images/logos/clickhouse.svg" alt="" width="18" height="18" /> ClickHouse | ✅ Deep integration |
| <img src="./apps/web/public/images/logos/postgresql.svg" alt="" width="18" height="18" /> PostgreSQL | ✅ Supported |
| <img src="./apps/web/public/images/logos/neon.svg" alt="" width="18" height="18" /> Neon | ✅ Supported |
| <img src="./apps/web/public/images/logos/supabase.svg" alt="" width="18" height="18" /> Supabase | ✅ Supported |
| <img src="./apps/web/public/images/logos/cloudflare.svg" alt="" width="18" height="18" /> Cloudflare D1 | ✅ Supported |
| <img src="./apps/web/public/images/logos/mysql.svg" alt="" width="18" height="18" /> MySQL | ✅ Supported |
| <img src="./apps/web/public/images/logos/mariadb.svg" alt="" width="18" height="18" /> MariaDB | ✅ Supported |
| <img src="./apps/web/public/images/logos/sqlite.svg" alt="" width="18" height="18" /> SQLite | ✅ Supported |
| <img src="./apps/web/public/images/logos/duckdb.svg" alt="" width="18" height="18" /> DuckDB | ✅ Supported |
| <img src="./apps/web/public/images/logos/sqlserver.svg" alt="" width="18" height="18" /> SQL Server | ✅ Supported |
| <img src="./apps/web/public/images/logos/oracle.svg" alt="" width="18" height="18" /> Oracle | ✅ Supported |
| <img src="./apps/web/public/images/logos/snowflake.svg" alt="" width="18" height="18" /> Snowflake | ✅ Supported |

### ClickHouse integration

Dory includes an operations interface for teams running ClickHouse.

- Monitor slow queries, errors, active users, latency, and throughput.
- Filter query activity by user, database, query type, and time range.
- Manage users and roles from the interface, including operations such as `GRANT` and `CREATE USER`.
- Apply privilege changes across a cluster with `ON CLUSTER`.

![ClickHouse monitoring dashboard showing query activity and latency](./public/monitor-overview.png)

<a name="quick-start"></a>

## 🚀 Quick start

### Install on macOS with Homebrew

```bash
brew install dorylab/dory/dory
```

### Run with Docker

With Docker installed, run the following command to start Dory Web.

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

Sign in with the default administrator account.

`Username: admin@getdory.dev`

`Password: admin`

Set the initial administrator with `DORY_INIT_USER_EMAIL` and `DORY_INIT_USER_PASSWORD`. To enable email verification, set `NEXT_PUBLIC_REQUIRE_EMAIL_VERIFICATION=true` and configure `RESEND_API_KEY` and a verified `EMAIL_FROM` address.

### Self-host with Docker Compose

Docker Compose runs self-hosted Dory with a dedicated PostgreSQL instance and persistent volumes.

```bash
cp docker-compose.env.example .env
# Edit .env and replace all placeholder secrets and passwords.
docker compose up -d
```

See the [self-hosting documentation](https://www.getdory.dev/docs/deploy/self-hosting) for deployment details.

## 🧩 Dory Agent Skill

Install the Dory skill for Codex, ChatGPT, Claude, or another client that supports Agent Skills.

```bash
npx skills add https://github.com/dorylab/skills --skill dory
```

The skill shows agents when to use Dory, how to call its MCP tools, and how to leave SQL, result sets, and findings in an editable workspace. Set up MCP separately to give your agent access to live databases.

## 🔗 Dory CLI and MCP

### Desktop MCP

Dory Desktop includes a local MCP endpoint. Agent clients can use your Dory connections, and Dory handles API authorization for you.

The [Dory MCP guide](./docs/mcp.md) covers three setups.

- **Desktop MCP** runs a local HTTP endpoint in Dory Desktop with managed authorization.
- **CLI MCP** uses `@getdory/cli` to run a standalone stdio server or a headless HTTP service.
- **Hosted bridge** connects to an existing Dory Web deployment through `mcp login` and `mcp bridge`.

Enable Desktop MCP in the app.

1. Open Dory Desktop.
2. Go to **Settings → Agent Access**.
3. Turn on **Enable**.
4. Add the local endpoint shown in Dory to your MCP client.

Desktop MCP uses this local endpoint by default.

```text
http://127.0.0.1:3318/api/mcp
```

Connect Codex CLI with the following commands.

```bash
codex mcp add dory --url http://127.0.0.1:3318/api/mcp
codex mcp list
```

Connect Claude Code with the following commands.

```bash
claude mcp add --transport http dory http://127.0.0.1:3318/api/mcp
claude mcp list
```

Dory manages the Desktop MCP grant automatically. Agents can use the local endpoint to list connections, inspect schemas, read saved queries, preview tables, and run read-only SQL to gather context for an analysis.

For other deployments, including headless setups, use [`@getdory/cli`](./packages/cli/README.md) and follow the [Dory MCP guide](./docs/mcp.md).

### CLI, headless, and hosted setups

Use `@getdory/cli` to run MCP or Dory Actions without opening the desktop app. Start a standalone stdio or HTTP server, reuse Desktop data with `--data desktop`, or bridge to an existing Dory Web deployment.

Use stdio when the MCP client and Dory run on the same machine.

```bash
codex mcp add dory -- npx -y @getdory/cli mcp serve --stdio --data standalone
codex mcp list
```

```bash
claude mcp add dory -- npx -y @getdory/cli mcp serve --stdio --data standalone
claude mcp list
```

For a long-running local HTTP endpoint, generate a token and start the server.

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

Connect Codex CLI to that HTTP endpoint.

```bash
codex mcp add \
  --url http://127.0.0.1:3318/api/mcp \
  --bearer-token-env-var DORY_MCP_TOKEN \
  dory
```

Connect Claude Code to that HTTP endpoint.

```bash
claude mcp add \
  --transport http \
  dory \
  http://127.0.0.1:3318/api/mcp \
  --header "Authorization: Bearer $DORY_MCP_TOKEN"
```

Use a hosted bridge to connect to an existing Dory Web deployment.

```bash
npx -y @getdory/cli mcp login --url https://your-dory-host
codex mcp add dory-hosted -- npx -y @getdory/cli mcp bridge --url https://your-dory-host
claude mcp add dory-hosted -- npx -y @getdory/cli mcp bridge --url https://your-dory-host
```

See the [CLI guide](./packages/cli/README.md) for headless and storage options, or the [MCP bridge package](./packages/mcp/README.md) for the standalone hosted bridge.

## 🧠 Supported AI providers

Dory supports pluggable AI providers. Set the appropriate environment variables to switch model providers.

| Provider | `DORY_AI_PROVIDER` value | Description |
| --- | --- | --- |
| OpenAI | `openai` | Default provider using the official OpenAI API |
| OpenAI-compatible | `openai-compatible` | Any service with an OpenAI-compatible API |
| Anthropic | `anthropic` | Claude models from Anthropic |
| Google | `google` | Gemini models from Google |
| Qwen (Alibaba) | `qwen` | Qwen models through DashScope’s OpenAI-compatible endpoint |
| xAI | `xai` | Grok models from xAI |

## 🗺️ Roadmap

- [Dory roadmap](./ROADMAP.md)
- [GitHub Discussion #35](https://github.com/dorylab/dory/discussions/35)

## ⚙️ Tech Stack

- Next.js + React + Tailwind
- Drizzle ORM
- AI SDK integration for multiple models
- PGlite
- Resend
- shadcn/ui
- Monaco Editor

## 🎯 Who is it for?

- Data engineers
- Data analysts
- Database platform teams
- Agent builders who need a database execution layer
- ClickHouse operations teams

## Data storage

Dory Desktop stores workspace data such as SQL tabs and saved queries on your device. A Docker Compose deployment stores workspace data in its PostgreSQL database. AI requests go through the provider configured for your workspace or deployment.

## 📄 License

Dory is open source under the [Apache-2.0 license](./LICENSE).
