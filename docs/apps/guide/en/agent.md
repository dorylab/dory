# Build with an Agent

Replace the bracketed task, then paste this prompt into your coding agent. For example, filter ClickHouse API logs by status and expand a record.

```text
Build a Dory App for [describe the task]. Use the dory-app-dev skill or the project AGENTS.md. For a new data source use remote-driver or directory-driver with the built-in Explorer. For a custom page implement all four languages. Preview with sample data, test and package locally. Share the preview, commands, checks and artifact path. Ask before using real data, signing or publishing. Add an isolated TypeScript backend if needed. Mock external services and ask before sending data.
```

Install the development skill after publication. Before publication use the bundled `skills/dory-app-dev` directory or the project’s `AGENTS.md`.

```bash
npx skills add dorylab/skills --skill dory-app-dev
```

For Codex run `codex plugin marketplace add dorylab/skills` and select Dory App Developer. Inspect the diff, exercise the preview and compare test output with the handoff. Never paste credentials into the prompt.

See also · [quickstart](quickstart.md) · [examples](examples.md) · [cli](cli.md) · [testing](testing.md) · [backend](backend.md)
