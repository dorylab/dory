# GitHub Knowledge Connector

Dory can synchronize Markdown, YAML, and TXT documents from a GitHub.com repository into a knowledge base. Each connector follows the selected files and folders on the repository's default branch and treats GitHub as the source of truth.

## GitHub App setup

Create a GitHub App for the Dory deployment with these settings:

- Repository permission: **Contents — Read-only**
- Subscribe to events: **Push**, **Installation**, and **Installation repositories**
- Setup URL: `https://<your-dory-host>/api/knowledge/connectors/github/setup`
- Webhook URL: `https://<your-dory-host>/api/webhooks/github`
- Request user authorization (OAuth) during installation: disabled

The App can be private to one GitHub organization for an internal deployment, or public when users from other GitHub organizations need to install it.

Configure the Dory server with:

```dotenv
GITHUB_APP_ID=<github-app-id>
GITHUB_APP_SLUG=<github-app-slug>
GITHUB_APP_PRIVATE_KEY="-----BEGIN RSA PRIVATE KEY-----\n...\n-----END RSA PRIVATE KEY-----"
GITHUB_APP_WEBHOOK_SECRET=<webhook-secret>
```

The private key and webhook secret must stay server-side. Restart or redeploy Dory after setting the variables.

## Synchronization behavior

After installing the App, a Dory workspace administrator selects an accessible repository and its files or folders. Dory recursively synchronizes `.md`, `.markdown`, `.yaml`, `.yml`, and `.txt` files up to 10 MB each.

- The first synchronization starts when the connector is created.
- **Sync now** queues a manual synchronization.
- Web deployments queue synchronization after pushes to the default branch.
- Removed files are removed only from the connector-managed knowledge sources.
- If a synchronization fails, Dory keeps the last successful content and displays the error.
- GitHub-managed sources are read-only in Dory. Edit them in GitHub and synchronize again.

## Desktop runtime

In a packaged desktop app, choose **Connect GitHub** to open the system browser. Install or configure the GitHub App for the repository, authorize your GitHub account, then choose **Back to Dory**. The file picker shows repositories that both your account and the installation can read. Use **Sync now** for subsequent updates.

The desktop app uses the origin of its configured Dory cloud API for discovery, installation, token exchange and refresh. Stable builds default to `https://app.getdory.dev`, and official beta packages supply `https://beta-app.getdory.dev`. Set `DORY_GITHUB_BROKER_URL` only to override that origin for a custom desktop distribution. Dory stays on the selected service when authorization is unavailable.

Use a separate GitHub App for each deployment so that the [Setup URL](https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/about-the-setup-url), callback and browser cookie share one origin. For the stable service:

1. Set **Setup URL** to `https://app.getdory.dev/api/knowledge/connectors/github/setup`. Enable **Redirect on update** and leave **Request user authorization during installation** disabled.
2. Register `https://app.getdory.dev/api/knowledge/connectors/github/desktop` under **Identifying and authorizing users → Callback URL**.
3. Set `GITHUB_APP_SLUG`, `GITHUB_APP_CLIENT_ID` and `GITHUB_APP_CLIENT_SECRET` from this GitHub App in the production server environment. Keep the existing persistent `DS_SECRET_KEY` (32 bytes, base64-encoded). The GitHub login settings `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET` are separate. A desktop-only authorization service can omit the Web connector's private key and webhook settings.
4. Redeploy and check [the production capability endpoint](https://app.getdory.dev/api/knowledge/connectors/github/desktop?capabilities=1) before distributing a build. A response of `{"configured":true}` confirms the service has its settings. Verify the registered URLs separately by authorizing a test repository, returning to Dory and syncing a selected file.

The desktop service stores the user's grant encrypted in its local database. The GitHub App private key and OAuth client secret stay on the service. The handoff uses an expiring browser-bound state, a single-use GitHub code and PKCE. Stable builds return through the `dory` protocol and beta builds through `dory-beta`.

When a service changes or an older grant has no recorded issuer and needs refresh, open the existing connection and choose **Reauthorize GitHub**. Grant access to the same repository, return to Dory and confirm the sync. Dory checks the repository ID and original folder, then replaces the grant and queues a sync. The connection, selection and existing documents are preserved. Only the original creator with knowledge management permission can reauthorize the connection.
