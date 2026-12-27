# Report schedules and delivery

## Choose how to refresh

Open **Refresh data** in a saved report. **Refresh data only** is the default. Review the read-only queries, their affected components and the identity selected for each source. The new results become available together after every query succeeds. Reopen the latest successful batch here or choose it during a presentation. New batches do not interrupt slide playback. Publications configured to follow this revision can receive the new numbers.

Choose **Save a new version** to record updated visuals in the report history. Check narrative claims and citations against the updated numbers. Review schedules and publications before moving them to the new revision.

## Try it in a private workspace

1. In Work, open a saved Report with a metric or chart backed by a database query. In **Schedules & inbox**, name the schedule, choose a specific identity for each source, set an IANA time zone and create the schedule.
2. Select **Run now** and check the run history. **View refreshed data** shows the latest successful batch. Review conclusions that still refer to the old evidence before editing the document.
3. In **Publish**, select the components to release. Use **One workspace member** and your own address for a private test. Enable **Subscribe**. If the published numbers should advance, select the option to follow successful refreshes. Save the publication.
4. In the active publication, choose **Subscribe**. Choose **Inbox** and **Key metrics**. Check the preview before saving. Run once and open the unread entry in **Reports → Schedules & inbox**.
5. To stop future processing, pause a schedule or unsubscribe. To withdraw access, revoke the publication. Previously delivered emails and downloaded files remain with recipients.

## Execution and recovery

Web runs schedules in the application server. Desktop runs them locally. Desktop users can opt into background operation from storage settings or the schedules panel. Pausing residence still allows jobs to run while the app is open. **Quit completely** stops the local service. Keep one owner of the PGlite data directory. An independently configured CLI instance can point at a different workspace.

Personal refreshes check membership, project selection, source scope, report rights and the explicitly chosen connection identities. An administrator can grant an organization service account access to a single revision of a non-project report and its selected read-only queries. This authorization survives departure of the author. To rotate a binding, create a replacement grant where needed, reconfigure the schedule and resume it after reviewing the new selection. Disabling an account fences its current work and pauses its schedules.

An administrator taking over a team schedule can open **Reports → Schedules & inbox → Reconfigure** without opening the author's private report. This entry point offers only existing service grants for that report and revision. Select a replacement and **Save paused**, then **Resume** when ready. The original author's personal connections and other versions remain private.

A schedule supports hourly, daily or weekly execution. Sunday is 0. A missing local time during a daylight-saving transition is skipped. A repeated time runs at its first occurrence. After downtime, only the latest due occurrence is recovered. Each occurrence has one database row. Workers use a 90-second lease with a 20-second heartbeat. An interrupted read can be reclaimed. If a network send might already have reached the recipient, verify the channel receipt and acknowledge the unknown outcome before resuming.

Refreshes require 1–20 supported read-only SELECT statements on SQLite, DuckDB, PostgreSQL or ClickHouse, with at most 500 complete rows per result and 4 MiB per batch. Aggregate large tables in the saved SQL. Attached files and external table functions are excluded from unattended execution. All dependencies must succeed together. A revision change, missing source or incompatible fields pauses the schedule. A successful batch preserves the original prose and saved version. Keep a maximum of 10 batches per revision, 100 execution records per schedule and 10 encrypted inbox messages per subscription. The panel shows up to 30 recent attempts.

## Delivery configuration

The inbox works with internal grants. External delivery needs a reachable self-hosted deployment. Configure a stable shared encryption key using Dory's existing `DS_SECRET_KEY` setup. Use the same key across replicas. Set `DORY_REPORT_PUBLIC_URL` to the HTTPS application origin if it differs from `BETTER_AUTH_URL`. Set `DORY_REPORT_AUTOMATION_DISABLED=1` on each replica to stop scheduling. Restart after changing these settings.

| Channel | Destination | Formats |
| --- | --- | --- |
| Inbox | Signed-in recipient | Link, metrics, AI summary, PNG, PDF |
| Email | One authorized address per subscription | Plain text and HTML, PNG, PDF |
| Webhook | Public HTTPS endpoint | JSON with message text and optional base64 files |
| Slack | Incoming webhook | Text and link |
| Feishu | Custom bot webhook | Text or interactive card |
| DingTalk | Robot webhook | Text and link |
| WeCom | Group webhook | Text or news card |

Use the regular SMTP or Resend settings for email. Group channels and Webhooks require an approved external publication. Confirm the destination and scope before enabling any outbound delivery. Webhook targets use public IPv4 addresses over HTTPS without redirects. The delivery identifier is sent as `Idempotency-Key` and the JSON field `id`. Consumers should deduplicate on that identifier. Event `report.published` version 1 includes `revision`, optional `refreshedAt`, `text` and `attachments` with filename, content type and base64 data.

Only selected published values enter a summary. With no selected summary the model is never called. If summary generation fails, supported remaining content is delivered and the omission is recorded. Files require download permission. Password-protected links support link-only delivery. PNG and PDF rendering requires a Playwright-compatible Chromium installation on every worker. Set `DORY_REPORT_CHROMIUM_PATH` for a custom executable and install fonts for your report languages. Rendering disables page scripts and network requests. The combined encoded file allowance is 8 MB. Images are limited to 16,000 CSS pixels in height.

Fixed publications follow their own schedule. A following subscription checks for a new successful batch of its approved revision at each scheduled time. If the refresh and delivery are due together, delivery waits for refresh to finish. Revoking rights, changing a grant, changing the recipient or losing a required download permission can block delivery. Check the schedule, reconfigure and review the preview before resuming. Accepted delivery means the channel has taken the message. Only the inbox can additionally report an open.
