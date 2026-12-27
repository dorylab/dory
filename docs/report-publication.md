# Report and Work sharing

## Publish a report

Save a completed report and open **Publish** in the layout you want to share. Pick the audience, an independent title, visible metrics or charts, and an expiry. Check the preview before publishing. Hidden components and hidden dashboard pages are excluded. The report body, query text, retained evidence, source Work and original editing session stay private. Labels, chart categories and tooltips are part of the visible result. Review them for sensitive text.

- **Member** and **workspace** publications appear under **Reports → Shared with me**. The recipient needs an active membership and report read access. Use **Preview member access** to see how workspace permissions affect a named recipient. Download requires export access. Questions need Work read and write access. Layout editing requires report write access.
- **Public links** are bearer links. An optional password adds a second check. Rotate a link to replace the address or revoke the publication to close it. Disabling downloads removes the authorized export path. Existing copies and content already displayed on a device cannot be recalled.
- **Embed** allows one exact HTTPS origin. Local development also accepts a loopback HTTP origin. A fixed embed displays the same projection to all visitors. Use an identity-based embed for per-visitor restrictions. The origin restriction alone does not authenticate an individual.

Use a reachable Web deployment for links and embeds. Preserve a unique, secret, base64-encoded 32-byte `DS_SECRET_KEY` across all server processes and restarts so links can be copied and delivered later. Keep access tokens out of access logs. The Desktop runtime disables publishing external links and embeds.

By default the saved version and displayed data remain fixed. Following approved refreshes updates eligible results for that same revision. A revision change, incompatible query or mismatched workspace chart projection cannot silently replace the approved content.

## Interactive results

Choose a common dimension and allow values explicitly. Enable breakdowns only if readers should see the individual values and their results. Each request reapplies the authorized scope before any reader-selected filter. Scope-dependent views require complete data. Precomputed workspace charts cannot be narrowed. Bind a sum, count, ratio or margin to multi-row metrics first.

Each publication supports one dimension and one optional scenario model. Publish the sum or count metrics for all aggregates used by the model, with the same source. A margin alone cannot authorize simulations that depend on revenue and cost. Only validated inputs and calculated display results are returned. Trials are private. Downloads and subscriptions use the published baseline unless the publisher explicitly includes scenario assumptions and results.

Editors can rename approved components, set metric decimal places and switch simple bar, line and area charts. These changes apply across layouts. Order and width apply to the selected layout. The editor cannot change the underlying data, calculation, workspace chart specification or private text. Saving creates a new version of the original report. The published version stays fixed. A stale edit keeps the reader’s draft for comparison.

## Continue in personal Work

1. Open a shared report or Work snapshot in **Reports → Shared with me**. Select any approved filters or scenario values. Choose **Start a new Work analysis**. A previous private thread can also be carried into a separate analysis with **Continue in my Work**.
2. Use **Save my draft** to keep a question for later. Reopen the conversation from **Work → My analyses of shared results**. Search by the source title or first retained question. **Open shared source** takes you back to the authorized view. Removing an analysis deletes only that conversation and draft.
3. The conversation references one grant. The source, filters and permissions are checked again on access. An answer uses the approved display and up to six recent turns with the same filter and scenario settings. It cannot call tools or use the author’s identity, connections, evidence or original chat. Filters, questions and results stay out of the URL. A reader can keep up to 20 analyses per grant, with the latest 30 turns in each.
4. Removing question permission clears the private analyses for the grant. Revoking the share also removes the private reader state. Server checks block new requests and late answers after withdrawal. The visible list and open view recheck periodically and on window focus.

## Report roles

The viewer preset enables private questions where the member has Work access. The editor preset adds titles and layout changes. The manager preset also enables downloads, subscriptions and one level of delegation. The workspace still checks each capability independently. Review the checkboxes before granting access.

Managers can share the approved, fixed presentation with a member, create a public link or provide a fixed iframe for an allowed site. They can withdraw the grants they created. Removing a parent permission permanently disables child grants that needed it. Restoring that permission requires new child grants. Only the report owner can configure identity mappings or change the published data scope.

## Identity-based iframe

1. Set the allowed portal origin and approved values. Enable **Restrict data by portal identity**. Paste the portal RSA public key in SPKI PEM format. Keep the private key on the portal server.
2. Map stable portal subject IDs to subsets of the approved values. Check each mapping with **Preview**. Publish and copy the publication ID and form snippet.
3. Derive the visitor ID from an authenticated portal session. Sign an RS256 JWT on the portal server using these claims.

| Claim        | Value                                                                                |
| ------------ | ------------------------------------------------------------------------------------ |
| `iss`        | Exact allowed portal origin including any non-default port, without a trailing slash |
| `aud`        | Publication ID                                                                       |
| `sub`        | Exact configured subject ID for the visitor                                          |
| `iat`, `exp` | Issued and expiration times in Unix seconds, at most 300 seconds apart               |

4. Substitute the signed JWT for `{{SIGNED_JWT}}` in the provided form. POST `assertion` as URL-encoded form data to the named iframe. The portal must send its origin as the referrer. Keep `sandbox="allow-forms allow-downloads"` on the iframe. Neither scripts nor same-origin access are needed.
5. Remove the iframe on logout or account change. Render a fresh frame and mint a new assertion for the new identity. An expired assertion, unknown subject, wrong site or revoked publication cannot fall back to broader access. Interactive forms expire with the assertion. Reload through the portal for a fresh session.

## Share Work separately

Open **Share Work snapshot** in a saved Work conversation. Select the questions, answers and chart series to include. Check each preview for confidential text. The snapshot excludes tool calls, attachments and the original conversation. A recipient can start a personal Work analysis only when the author permits questions. The share expires after seven days and can be revoked earlier.

## Local verification

From `apps/web`, run `DORY_PUBLICATION_BROWSER_TEST=1 node --import tsx --test scripts/tests/report-publication.test.ts`. The suite uses disposable PGlite storage and a loopback server to exercise a signed portal embed in Chromium. It does not contact a real portal or send notifications.
