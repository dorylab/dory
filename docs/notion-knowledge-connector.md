# Notion knowledge connector

Dory imports selected Notion pages and their child pages as read-only Markdown
documents. Readers of the Dory knowledge base can see the imported content even
if they cannot open the original page in Notion. Review the audience before
confirming a selection.

## Connect a workspace

1. In the [Notion Developer portal](https://app.notion.com/developers/connections),
   switch to the intended workspace. Create an [internal connection](https://developers.notion.com/guides/connections-and-tokens/internal-connections)
   with **API token** authentication. Only the **Read content** capability is needed.
   Dory rejects personal access tokens because they inherit the creator's access.
2. In **Content access**, share the pages Dory should read. Sharing a parent grants
   its descendants too. Copy the token from **Configuration**.
3. With knowledge management permission in Dory, open the knowledge base and
   choose **Add content → Connect external sources → Notion**. Enter the token, verify
   the workspace and search by page title. Select up to 100 starting pages and
   confirm sharing. Never paste the token into a knowledge document.
4. Open the connection to see its status, edit the selection, run a manual sync
   or disconnect. Documents include a link back to Notion, where the original
   permissions still apply.

Each Dory organization stores one encrypted credential per Notion workspace.
Each knowledge base has its own selection for that workspace. Updating a token
affects every connection using it in the organization and requires a replacement
for the same Notion workspace.

## Sync behavior

Dory queues a sync on connection, selection changes and token updates. An hourly
job refreshes the selection while a persistent Web or Docker service or Desktop
is running. On serverless deployments such as Vercel, initial and manual syncs
run after the response and are subject to the function timeout. For reliable
hourly refreshes, run a persistent worker against the same database.
A page selected twice through overlapping branches produces one document.
Pages containing child pages become folders with the parent's own document
inside. Renaming or moving a page within the selection preserves its document ID.

Dory reads [Notion-flavored Markdown](https://developers.notion.com/reference/retrieve-page-markdown)
and paginates [block children](https://developers.notion.com/reference/get-block-children)
using API version `2026-12-01`. The connector skips databases and their rows,
comments, attachments, embedded media and references to synced blocks elsewhere.
It does not follow ordinary links. For pages with excluded blocks or temporary
download URLs, Dory renders the visible block text as Markdown. This can simplify
inline styling and complex layouts. A truncated export can use the same fallback
when the block traversal accounts for every missing block.

A sync accepts up to 5,000 pages, 10 MB per document and 50 MB total. Dory
replaces the previous snapshot only after a complete read. Pages removed from
the selected branches disappear on the next successful refresh. If a selected
starting page becomes unavailable or a response is incomplete, Dory keeps the
last successful snapshot. Disconnecting removes the documents managed by that
connection from this knowledge base.

## Setup and troubleshooting

- Desktop manages its local encryption key. Web and Docker need a persistent
  base64-encoded 32-byte `DS_SECRET_KEY` shared by all replicas. Apply the
  normal Postgres or PGlite migrations before starting the new version.
  The Notion connector needs no OAuth callback, webhook or public hostname.
- **Missing page** — check the connection's content access and search again
  after [Notion indexes the change](https://developers.notion.com/reference/search-optimizations-and-limitations).
  Search is only used to choose pages. Sync reads the selected IDs directly.
- **Page unavailable** — restore access or remove that starting page from the
  selection. If a token is revoked, update it to resume affected connections.
- **Rate limit** — Dory respects [Notion retry delays](https://developers.notion.com/reference/request-limits)
  and retries temporary failures. Reduce large selections if syncing repeatedly
  exceeds the limits.
