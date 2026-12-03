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

Packaged desktop apps use the beta service for GitHub OAuth by default. Configure the following once on the beta deployment:

- Register `https://beta-app.getdory.dev/api/knowledge/connectors/github/desktop` under **Identifying and authorizing users → Callback URL** in the beta GitHub App.
- Keep the existing **Setup URL** ending in `/github/setup`. Enable **Redirect on update** to return to Dory after changing an existing installation.
- Set `GITHUB_APP_CLIENT_ID` and `GITHUB_APP_CLIENT_SECRET` from that GitHub App in the Vercel project's Production environment. The deployment also uses its persistent `DS_SECRET_KEY`. Redeploy the web service before distributing the desktop build.
- Check `/api/knowledge/connectors/github/desktop?capabilities=1` on the deployment. A ready broker returns `{"configured":true}`.

The desktop service stores the user's grant encrypted in its local database. The GitHub App private key and OAuth client secret stay on the service. The handoff uses an expiring browser-bound state, a single-use GitHub code and PKCE. Stable builds return through the `dory` protocol and beta builds through `dory-beta`. A custom desktop distribution can override the broker origin with `DORY_GITHUB_BROKER_URL`.
