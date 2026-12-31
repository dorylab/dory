# How Dory learns from Work

Use **Knowledge** to maintain shared Markdown documents, object documentation, `RULES.md` and verified queries. Dory can also learn from corrections in Work and from successful edits to AI-generated SQL. These insights start out private. You decide whether to use an insight for one analysis or incorporate it into a document.

## Maintain the data dictionary

Open **Knowledge → Data dictionary** and add objects from a linked data source. You can add a database, schema, table or view before writing anything. Adding a database leaves its tables unselected. Choose one object to see its documentation, child objects or fields, and any AI insights. Dory hides the insights section when there are none. Expand a table’s fields to see types and comments. A structure check can flag missing objects. If the source is offline, saved documentation remains available.

You can also open a table’s **Knowledge** tab in Data Sources. Select the knowledge base whose definition you want to edit. This tab and the dictionary edit the same Markdown file and revision. Each knowledge base can keep its own definition for the same table. Preview the content, then save with Cmd+S or Ctrl+S. If the document changed while you were editing, review the current version before saving again.

Removing a shared entry preserves the database object, personal entries and the original Markdown file. When you add the object again, you can choose to link the original document. Dory never relinks it automatically.

## Try a correction

1. Use a table named `rankings` containing five snapshots of one story. Select the relevant knowledge base and attach the table in Work. Tell Dory “Actually, count unique articles using distinct story_id.” You can also change an AI query from `COUNT(*)` to `COUNT(DISTINCT story_id)` and run the complete edited query.
2. Review the insight beside the original reply or in the table’s **AI insights** section. Correct the wording or ignore the insight there. Both locations show the same record. For an edited SQL Console draft, check the query result or recent history. The object still lists a pending insight after the query leaves recent history.
3. Start a new Work analysis of the same table. Ask for the article count. If the insight can change the result, Dory pauses before the relevant SQL. Choose **Use this time** to count one distinct article. A new analysis requires its own decision. Choose **Skip this time** to keep the existing definition.
4. If this definition belongs in shared knowledge, select **Add to document**. Check the audience, target and changes before saving.

Dory looks for reusable corrections and skips one-off instructions. For SQL it checks the source AI draft and successful execution. Detection covers unambiguous single-table changes to distinct counts, time grouping and selected business filters. A failure, partial execution, date-only edit, formatting change or pasted external query does not qualify. The SQL editor ties an applied draft to its user, workspace, connection, database and tab for up to 30 minutes. Recording an insight is optional and does not affect the query result.

## Where an insight applies

- **Object facts** such as a retired table or a partition constraint can be relevant across knowledge bases. The connection, catalog, database, schema, object type and name must match the object or one of its parents.
- **Business definitions** stay with the selected knowledge base. When Work needs a definition, it can ask which base to use. If no base was selected when you corrected Dory, find the private insight on the source message or object and choose **Link knowledge base**. This can create a personal directory entry. It does not add a shared table or publish a document.
- **Personal preferences** appear in Work and **Settings → Personal → Agent preferences**. You can review them without connecting a data source. Confirm a suggestion to use it as a default for language, time range, charts, SQL style or presentation in this workspace. Saving replaces the previous default in that category. Edit or remove it in Settings. An explicit request such as “this time show 30 days” overrides a seven-day default for that turn. Project requirements and formal rules still apply.

Work can ask about one relevant insight per analysis. A result-changing rule or query risk can pause SQL. Other hints appear beside the result without rerunning the query. A pending rule is never applied as a default. A decision is valid for the current question, owner and scope for up to 24 hours. If the rule, access or context changed, ask again. Choosing an insight never grants additional data access or write approval.

Two consecutive skips start a one-day pause. Further consecutive skips increase the pause to two, four and then seven days. **Stop reminding me** keeps the insight available for review. **Ignore** removes it from the pending list. Disabling Knowledge for a task suppresses object and business context. Personal Agent preferences are independent of the knowledge base selection.

## Review a proposed document change

The source knowledge base is preselected when eligible. You can change it before saving. Dory checks both the source and destination, including project restrictions. Object facts go to the corresponding object documentation. For a business definition, choose an editable Markdown file or preview a new one. Dory excludes `RULES.md`, verified queries and read-only external files from this flow.

Check the original Markdown, the proposed difference and any conflict warning. Switching targets regenerates the preview. You can edit the draft or cancel. If AI merging is unavailable, edit the draft manually. If the document changed, **Refresh comparison** keeps your previous draft for review. **Confirm and save** updates only the selected document and retires the insight together. A new shared dictionary entry is disclosed in the preview. Without write access you can still review and use private insights and copy their text.

Only the final Markdown is published. Review it for private information. Pending insights and personal preferences stay out of shared Knowledge search, general query history, CLI and MCP results. AI-assisted operations may send relevant content to the selected model provider. Review provider logging and any resulting analysis before sharing it.

## Existing documents and memories

Open **More → Historical memories** on the relevant object. Existing personal and team entries remain in their original scopes. A personal connection document belongs to one workspace member and data source. A team connection document belongs to one knowledge base and connection. Connection documents, revisions and existing Markdown files keep their original identities. Restoring an older document creates a new revision.

Existing notes and documentation remain subject to the original access checks. A conflict between applicable definitions can require a choice for the current task. Authorized clients can still read existing scoped context as described in [MCP](mcp.md) and [CLI](../packages/cli/README.md). A service credential cannot read another person’s private document.

## Deployment and rollback

Back up application storage. Apply the matching PostgreSQL or PGlite migrations through `0097_knowledge_candidates`. Migration 0096 adds dictionary bindings for existing documentation and scoped personal notes. Migration 0097 adds separate insight, provenance and decision records. Desktop and self-hosted Web use the same application. Keep existing credentials and encryption keys when upgrading.

Deploy hosted model endpoints that support private calls before updating Desktop clients. AI Bridge jobs do not receive private documents. To turn off one capability, set the corresponding server variable to `false` and restart. Keep the new tables during application rollback. Use document history to review changes already confirmed.

| Variable | Capability |
| --- | --- |
| `DORY_MEMORY_CANDIDATES` | Capture new insights from eligible Work or SQL activity |
| `DORY_MEMORY_CHAT_HINTS` | Learn from corrections in Work |
| `DORY_MEMORY_SQL_HINTS` | Learn from successful edits to AI SQL |
| `DORY_MEMORY_REMINDERS` | Review relevant insights in Work |
| `DORY_MEMORY_MERGE` | Preview and confirm document changes from insights |
| `DORY_AGENT_PREFERENCES` | Suggest and apply personal Work preferences |
| `DORY_MEMORY_CONTEXT` | Read existing memory context and check relevant insights |
| `DORY_MEMORY_LEARNING` | Existing SQL history preview and generation |
