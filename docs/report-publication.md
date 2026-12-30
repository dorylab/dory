# Report and Work sharing

## Share a fixed report

1. Open a saved report in Reports or Work and choose **Share**. The dialog starts with one named member, view only, and seven days. You can choose one, seven or thirty days. If your role permits only public sharing, the audience starts on **Anyone with the link**.
2. Check **Shared content** and **Preview**. The snapshot includes visible text, results, chart labels and all pages of each filtered table in the displayed order. Exclude individual items as needed. Hidden columns, original queries, connection metadata and underlying evidence stay private. Text and labels can still contain sensitive information. An incomplete table must be excluded or corrected. The limit is 50 items and 2,000,000 bytes of rendered HTML.
3. Choose an active member of the destination workspace or a public link. The member signs in and needs permission to read reports. Questions use only the approved snapshot and private conversation, and require Work read and write access. Public links can be forwarded. An optional password requires at least eight characters. Send it separately.
4. Enable downloads only if recipients may keep a copy. The author and any signed-in member receiving a member link need export permission. A public download requires the author's export permission. The HTML file includes all selected pages. Authors with export permission can print or save a PDF from Preview.
5. Choose **Create link** and send the resulting URL. Edits to the original do not change the snapshot. Use **Manage links** or **Reports → Shared by me** to retrieve the address, change permissions, rotate the URL or revoke it. Rotation invalidates the previous address. Previously saved copies cannot be recalled.

### Desktop and Web hosting

Web keeps snapshots on the current instance. Desktop can preview and print locally before connecting. In **Settings → Sharing service** or the share dialog, authorize a Dory account separately from your local workspace. Use Dory Cloud or a trusted HTTPS installation of Dory with the sharing service enabled. Confirm the account and workspace in the browser using the code shown on the desktop. Device authorization lasts 30 days. Reauthorize the same account and workspace if asked. Only the confirmed selection is uploaded when you create the link. The recipient can read it while the desktop app is closed.

Archiving the original revokes shares. Desktop queues revocation even when offline and retries on startup and reconnect. Until the service confirms, the link may still work. Switching service or disconnecting leaves existing links on their original service. To withdraw one immediately, open **Shared by me** on that service with the original account. Restoring the report does not restore revoked links.

### Upgrade checks for administrators

Apply migration `0089_report_share_snapshots` to PostgreSQL and update the bundled PGlite migrations with the app. Back up storage first. Upgrade the serving instances, Desktop and scheduled delivery workers together. Keep a stable `DS_SECRET_KEY` on each installation and across its replicas. Redact `/report-share/` URLs, sign-in return URLs and authorization requests from proxy and telemetry logs.

The new permission checks apply immediately to existing links and scheduled deliveries. Owners and admins can share internally and publicly. Data analysts can share internally. Members, viewers and custom roles without explicit grants have neither permission. Review `report.shareInternal` and `report.sharePublic` separately in role settings. Export access alone grants neither. Revoking export access removes downloads while an otherwise valid read grant continues to work.

Use an isolated Web instance for the optional Desktop integration test. Set `DORY_TEST_SHARE_SERVICE_ORIGIN` to its local HTTP loopback origin with a port. The test creates disposable accounts and requires a separate Desktop profile. Production sharing services require HTTPS.

## Advanced publishing and collaboration

Save a completed report and open **More → Advanced publishing and collaboration** in the layout you want to share. Pick the audience, an independent title, visible metrics or charts, and an expiry. Check the preview before publishing. Hidden components and hidden dashboard pages are excluded. The report body, query text, retained evidence, source Work and original editing session stay private. Labels, chart categories and tooltips are part of the visible result. Review them for sensitive text.

- **Member** and **workspace** publications appear under **Reports → Shared with me**. The recipient needs an active membership and report read access. Use **Preview member access** to see how workspace permissions affect a named recipient. Download requires export access. Questions need Work read and write access. Layout editing requires report write access.
- **Public links** are bearer links. An optional password adds a second check. Rotate a link to replace the address or revoke the publication to close it. Disabling downloads removes the authorized export path. Existing copies and content already displayed on a device cannot be recalled.
- **Embed** allows one exact HTTPS origin. Local development also accepts a loopback HTTP origin. A fixed embed displays the same projection to all visitors. Use an identity-based embed for per-visitor restrictions. The origin restriction alone does not authenticate an individual.

Use a reachable Web deployment for links and embeds. Preserve a unique, secret, base64-encoded 32-byte `DS_SECRET_KEY` across all server processes and restarts so links can be copied and delivered later. Keep access tokens out of access logs. Advanced external publishing and embedding require a Web deployment. Desktop uses the connected service for fixed snapshot links.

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
