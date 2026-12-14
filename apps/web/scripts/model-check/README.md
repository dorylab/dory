# Work model checks

Run `yarn models:check` in `apps/web` to exercise non-GPT model presets offline.
The harness runs serially in its own process. It replaces fetch with protocol fixtures,
uses Dory's provider factories and validates both streamed requests, including
the tool ID, tool result, reasoning history where applicable and final answer.
Fixtures verify the client contract. They cannot establish upstream availability.

Use `yarn models:check --live` only with authorized test credentials. Live checks
consume quota. Each route gets at most two inference steps, 512 output tokens
and 45 seconds per step. No automatic retries. The only tool returns an ephemeral
random code. No data source, conversation, title generation or default model is used.

- A configured Dory provider uses its own `DORY_AI_PROVIDER`, `DORY_AI_API_KEY`,
  `DORY_AI_MODEL` and optional `DORY_AI_URL`. Cloudflare also supports the existing
  account, gateway and run token settings. Set the provider explicitly.
- To include a Work deployment, supply `DORY_CHECK_ORIGIN` and its authorized
  test session via `DORY_CHECK_COOKIE` in the process environment. Use HTTPS or
  loopback. Do not commit secrets. The Work stream endpoint only accepts system
  configurations. Private organization configurations are listed separately and
  require direct provider credentials for live testing.
- The harness excludes GPT, Codex, automatic routing and opaque agent defaults.
  Use only deployments with explicit model routing and no upstream fallback.
- Markdown and JSON results go to `.tmp/model-check/` or `DORY_CHECK_DIR`.
  Set `DORY_CHECK_BASELINE` to a previous JSON report to compare offline results.
  Offline and live runs write separate files. The CLI exits nonzero on a failed
  check or a requested live run with no attempts. Review skipped routes separately.
