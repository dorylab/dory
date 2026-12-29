# Connection memory

Memory.md is Markdown attached to one data source. Dory stores the personal document under the current organization, member and connection. A team document belongs to one knowledge base and one linked connection. Existing knowledge files named Memory.md and RULES.md remain separate.

## Write and share

Open **Connection memory** from a data source card, the SQL Console query sidebar or Knowledge. You can write, preview and restore personal versions without configuring AI or creating a knowledge base. Restoring an old version creates a new revision.

To share, save the personal document first. Open **Team memory**, check the target knowledge base, then select the exact passage in your personal document. Choose **Replace a passage** to select a unique passage in an existing team document. Otherwise the selection is appended. Check the diff and the audience before choosing **Publish to team**. A member with knowledge write access can publish directly. A concurrent change requires reviewing the current version. Later personal edits do not change the published text.

## Collect suggestions

- A successful, single-statement SQL Console query can trigger a filter suggestion. The initial threshold is three distinct, verified executions within seven days in the same database. Dory checks at most 120 recent eligible queries. Ignoring a filter suppresses it for 30 days. Replayed results do not run the check.
- Work and SQL Copilot Ask can suggest a business definition the user explicitly supplied. Suggestions use deterministic checks. Dory does not start a model call to produce a hint. The existing SQL handoff proposal has its own personal save action.
- **Learn from SQL history** is manual. Check the exact masked samples, the personal context, model and estimated usage before confirming. Samples exclude result sets. A preview expires after ten minutes. Confirming it allows at most one generation, even if the request times out. Select and edit individual changes, inspect the diff and save. Local command-line agents do not provide this single-generation guarantee.

## Use and verify

Dory uses the current connection and its authorized knowledge bases. Explicit instructions and applicable RULES.md take precedence. A material difference between definitions requires a choice for the current task. A choice never changes a saved definition. Turning off Knowledge for a task skips memory. AI may use private context to compute answers. Review the final answer and report before sharing.

See [MCP](mcp.md) and [CLI](../packages/cli/README.md) for external read access. Authorize personal access only for your own client. A service credential cannot read another person's private document.

## Deployment and rollback

1. Back up application storage. Apply the matching PostgreSQL or PGlite migrations, including `0094_knowledge_memory`. Desktop and Web share the same implementation.
2. Deploy the hosted model endpoints before updating Desktop clients. Requests carrying private context use `privateCallOptions` on both generation and streaming endpoints. Older hosts cannot process those calls. AI Bridge jobs do not receive private documents. Review any logging by the selected model provider separately.
3. With two users, check that the second user sees only the selected team passage. Revoke the source grant and repeat the reads. Verify that a different connection containing identically named tables has its own memory.
4. To stop one capability, set the corresponding server variable to `false` and restart. Manual version history stays available. When reverting the application, leave the new tables in place to preserve revisions.

| Variable | Capability |
| --- | --- |
| `DORY_MEMORY_CONTEXT` | Memory reads for Work, Copilot and external agents |
| `DORY_MEMORY_SQL_HINTS` | SQL result suggestions |
| `DORY_MEMORY_CHAT_HINTS` | Suggestions after a chat reply |
| `DORY_MEMORY_LEARNING` | SQL history preview and generation |
