<p align="center">
  <img src="./public/app.png" alt="Dory" width="96" />
</p>

<h1 align="center">Dory</h1>

<p align="center"><strong>A data analysis workspace where people and AI agents work together</strong></p>

<p align="center">English · <a href="./docs/readme-cn.md">简体中文</a> · <a href="./docs/readme-es.md">Español</a> · <a href="./docs/readme-jp.md">日本語</a></p>

<p align="center">
  <a href="https://sourceforge.net/projects/dorystudio/"><img src="https://b.sf-syn.com/badge_img/4073857/oss-rising-star-white?achievement=oss-rising-star" alt="SourceForge Rising Star Award" width="125" /></a>
  <a href="https://sourceforge.net/projects/dorystudio/"><img src="https://b.sf-syn.com/badge_img/4073857/oss-users-love-us-white" alt="SourceForge Users Love Us Award" width="125" /></a>
</p>

Ask an agent to query your database and write a report using your team’s metric definitions. Want to check a number? Open the SQL and results behind a chart, adjust the query, run it again, and update the same report.

[Download Dory Desktop](https://github.com/dorylab/dory/releases) · [📦 Quick start](#quick-start) · [🔗 Connect Codex or Claude Code](#connect-an-external-agent) · [🏠 Self-hosting](https://www.getdory.dev/docs/deploy/self-hosting)

You can [try Dory in your browser](https://app.getdory.dev/sign-in) without signing up. On the sign-in page, select **Try Dory without an account**.

## 🎯 Which domains had the most distinct posts in the Hacker News top ten?

**Decide what counts.** A post can stay in the top ten across several snapshots. In the built-in Hacker News Demo, the project knowledge base defines a domain’s rank by the number of distinct posts it placed in the top ten. Using that rule, the agent finds that GitHub led the full period with 110 posts.

![Report ranking Hacker News domains by distinct top-ten posts across all snapshots](./public/readme/hn-report.png)

<details>
<summary>🧠 See the ranking rule in the project knowledge base</summary>

![The Hacker News Rankings project definition for counting distinct posts and ranking domains](./public/readme/hn-knowledge.png)

</details>

**Do the same domains lead in the final week?** Open the chart’s SQL from the report and narrow the time filter to the final seven days in the dataset. Keep the same counting rule and run the query again to see the new counts.

![SQL workspace showing the seven-day filter and the resulting domain rankings](./public/readme/hn-sql.png)

**Update the report with your results.** GitHub still leads with 19 posts. BBC moves from fifth across the full period to second in the final week with 5 posts. Here’s the updated chart in the same report.

![Updated report showing GitHub first and BBC second in the final seven days](./public/readme/hn-updated.png)

Which five BBC posts made the top ten? Select **Continue analysis** in the report to return to **Work** and ask the agent while the report stays in view.

<details>
<summary>See the follow-up question in Work</summary>

![A question about the five BBC posts on the left in Work, with the current report on the right](./public/readme/hn-work.png)

</details>

<a name="quick-start"></a>

## 🚀 Quick start

🍺 On **macOS**, install Dory with Homebrew.

```bash
brew install dorylab/dory/dory
```

For **macOS or Windows**, you can also [download an installer](https://github.com/dorylab/dory/releases). Open Dory, select **Try Dory without an account** on the sign-in screen, and add a database connection.

Run your first query in the SQL workspace, or choose a data source in Work and ask the agent a question you’d usually answer with SQL. If your team has its own definition of a metric, add it to the project knowledge base for the agent to use.

### Supported databases

| Type | Databases and services |
| --- | --- |
| PostgreSQL and hosted services | <img src="./apps/web/public/images/logos/postgresql.svg" alt="" width="18" height="18" /> PostgreSQL ✅<br><img src="./apps/web/public/images/logos/neon.svg" alt="" width="18" height="18" /> Neon ✅<br><img src="./apps/web/public/images/logos/supabase.svg" alt="" width="18" height="18" /> Supabase ✅ |
| MySQL family | <img src="./apps/web/public/images/logos/mysql.svg" alt="" width="18" height="18" /> MySQL ✅<br><img src="./apps/web/public/images/logos/mariadb.svg" alt="" width="18" height="18" /> MariaDB ✅ |
| Analytical databases and data warehouses | <img src="./apps/web/public/images/logos/clickhouse.svg" alt="" width="18" height="18" /> ClickHouse ✅ (deep integration)<br><img src="./apps/web/public/images/logos/duckdb.svg" alt="" width="18" height="18" /> DuckDB ✅<br><img src="./apps/web/public/images/logos/snowflake.svg" alt="" width="18" height="18" /> Snowflake ✅ |
| SQLite and hosted services | <img src="./apps/web/public/images/logos/sqlite.svg" alt="" width="18" height="18" /> SQLite ✅<br><img src="./apps/web/public/images/logos/cloudflare.svg" alt="" width="18" height="18" /> Cloudflare D1 ✅ |
| Other relational databases | <img src="./apps/web/public/images/logos/sqlserver.svg" alt="" width="18" height="18" /> SQL Server ✅<br><img src="./apps/web/public/images/logos/oracle.svg" alt="" width="18" height="18" /> Oracle ✅ |

## ✨ An everyday SQL workspace

Use Dory as your daily SQL client to browse schemas, write queries, and inspect results. Open a query from a report and you can keep working in the same editor.

![Dory’s database explorer, tabbed SQL editor, and query results](./public/actions.png)

| Task | What you can do in Dory |
| --- | --- |
| Explore a database | Browse tables, columns, and other objects. See primary keys, foreign keys, and cross-schema relationships in the diagram. |
| Write queries | Edit SQL in multiple tabs. Ask the AI assistant to explain, rewrite, or fix a query using the current schema. |
| Analyze results | Inspect multiple result sets, search and filter rows, then chart or export the results. |
| Reuse your work | Browse execution history, save queries, and open SQL tabs and results left by an agent. |

<details>
<summary>See the schema diagram and ClickHouse tools</summary>

Search for tables, filter by schema, or show only key columns. Export the diagram as PNG or SVG.

![Schema diagram showing table columns and relationships](./public/schema-graph.png)

For ClickHouse, inspect slow queries, errors, latency, and throughput. Filter query activity by user or database and manage users, roles, and cluster-wide permissions.

![ClickHouse monitoring dashboard showing query activity and latency](./public/monitor-overview.png)

</details>

<a name="connect-an-external-agent"></a>

## 🔗 Connect an external agent

Codex CLI, Claude Code, and other MCP clients can use the database connections you’ve already set up in Dory. An agent can explore schemas, read saved queries, run read-only SQL, and leave a query in your desktop workspace for you to open.

1. In Dory Desktop, go to **Settings → MCP** and turn on **Enable**.
2. Copy the local MCP address shown there. The commands below use the default address.
3. Run the commands for your client.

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

Try asking, “List my Dory connections, let me pick one, and then show me its tables.”

**🧩 Optional Dory Agent Skill.** Install the skill to give your agent instructions for using Dory’s tools. The agent needs an MCP connection to query a database.

```bash
npx skills add https://github.com/dorylab/skills --skill dory
```

For the standalone CLI, headless mode, or a bridge to an existing web deployment, see the [MCP guide](./docs/mcp.md) and [CLI documentation](./packages/cli/README.md).

## ⚙️ Self-hosting and data storage

Dory Desktop stores workspace data, including SQL tabs and saved queries, on your machine. A self-hosted Docker Compose deployment stores that data in its PostgreSQL database. AI requests go to the model provider configured for your workspace or deployment.

From the repository root, copy the configuration file, set your secrets and passwords, and start the services.

```bash
cp docker-compose.env.example .env
# Edit .env and replace the placeholder secrets and passwords.
docker compose up -d
```

Use `DORY_AI_PROVIDER` to select OpenAI, Anthropic, Google Gemini, Qwen, xAI, or an OpenAI-compatible service. See the [self-hosting guide](https://www.getdory.dev/docs/deploy/self-hosting) for deployment steps and environment settings.

## 🤝 Project and community

[Website](https://www.getdory.dev) · [GitHub knowledge connector](./docs/github-knowledge-connector.md) · [🗺️ Roadmap](./ROADMAP.md) · [Discussions](https://github.com/dorylab/dory/discussions) · [Contributing](./docs/contributing.md)

📄 Dory is open source under the [Apache-2.0 license](./LICENSE).
