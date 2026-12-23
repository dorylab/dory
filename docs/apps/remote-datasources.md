# Remote data sources

Elasticsearch Studio and MongoDB Studio are independent read-only Dory apps. Both require a host, SDK and App Kit with remote data source API v2. Existing directory drivers and connection apps keep API v1. The two workspaces accept JSON and run their own drivers. They do not use the SQL console.

## Install and connect

Build the host and run database migrations as described in [App Center](README.md). For private testing, build each plugin on its target platform, run `npm run package:local`, then [install the matching local archive](local-install/en.md) from `dist/local`. Desktop uses macOS arm64. Web uses the **server's** Linux x64 or arm64 architecture, independent of the browser. Review the package before approving a local native driver. Its Node process can access the network and receives the decrypted configuration.

- **Desktop** — In App Center, select the installed app and choose **New Connection**. Enter the settings, test and create the connection. Electron encrypts the configuration with `safeStorage` in the user's local profile. The OS key store must be available.
- **Self-hosted Web** — Docker enables App Center by default. For direct Linux Web deployments, set `DORY_APPS_ENABLED=true` and configure a platform administrator. Use persistent app storage and keep a stable `DS_SECRET_KEY` (base64 of 32 random bytes). For a fresh deployment generate this once with `openssl rand -base64 32`. Preserve any existing key and back it up separately from the database. Remote sources do not need a dataset mount. In **App Center → Remote data sources**, an administrator (including a Docker organization owner or admin for their own organization) selects the app, names the source, enters and tests the settings and assigns it to one organization. Members with connection permissions can pick that assignment when creating a connection. Only the server needs database network access.
- **Rotation** — Re-enter all fields when updating a source. Existing secrets are never populated back into the form. On Web, assignments use an opaque handle and grant ID. Replacing or removing a grant invalidates access under the previous grant. Unassigning removes its sealed configuration. Recheck dependent connections after changes. Changing the master key without migrating encrypted values makes stored secrets unreadable.

| Plugin            | Connection                                                                                                             | First query                                                                                                            |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Elasticsearch 8/9 | Cluster root URL (including Elastic Cloud HTTPS), optional Basic or encoded API key, optional CA PEM and default index | Select an index, run `{"query":{"match_all":{}},"size":20}`, expand a hit and use Next page.                           |
| MongoDB 7/8       | `mongodb://` or Atlas `mongodb+srv://`, or manual hosts with optional SCRAM, auth database, replica set and TLS        | Pick a database and collection. Run Find with `{"filter":{},"limit":20}` or Aggregate with `[{"$count":"documents"}]`. |

Use HTTPS or TLS for credentials. Allow private networks only for reviewed destinations. For non-SRV replica sets list all advertised member hostnames. Default indexes and databases are navigation preferences. Restrict access at the database itself with a dedicated read-only principal for the intended indexes or databases and read-only metadata access. The Dory connection can expose everything visible to that principal to authorized members. Restrict driver egress at the OS or container level. Connection tests check connectivity, and some metadata or data operations can still require additional privileges.

## Implement a driver

Use `schemaVersion: 2`, `apiVersion: 2`, `type: "datasource"` and a non-directory `driver.fields` array. The UI uses `<DoryProvider apiVersion={2}>`. The app's frontend receives a scoped SDK session. Keep secrets, transport and database clients inside the trusted driver. This version supports the bundled driver and static UI without an app backend.

```json
[
    { "key": "endpoint", "kind": "text", "label": "Endpoint", "required": true },
    { "key": "auth", "kind": "select", "label": "Authentication", "options": ["None", "Token"], "required": true },
    { "key": "token", "kind": "password", "label": "Token", "required": true, "when": { "key": "auth", "value": "Token" } }
]
```

Declare up to 32 unique fields. Other kinds are `boolean`, `number` and `textarea`. A condition must reference an earlier select option. The host validates visible fields, strips hidden or unknown values and passes `{ remote: Record<string, string> }` to `AppDriver<RemoteConfig>` for test and open. Parse numeric and boolean strings explicitly. Validate driver-specific options and every invocation, enforce per-query limits, handle cancellation and release cursors on close. Return sanitized errors. Never log connection settings or include credentials in fixtures or app state. The CLI preview uses sample data.

Web reuses the assignment and connection tables with a `remote:` handle. Migration `0072_app_remote_sources` adds encrypted storage to both PostgreSQL and PGlite. Each secret uses a key derived for the assignment, organization and app. The database layer checks the current grant on lookup.

## Test local builds

Build both sibling apps with their respective README instructions. With Docker running, from the Dory repository root use packages built for the current machine.

```sh
yarn workspace @dory/app-host build
node --import tsx scripts/acceptance/remote-datasources.mjs ../elasticsearch-studio/dist/local ../mongodb-studio/dist/local
```

The script approves the supplied local code in a temporary App Host, acknowledges the install probe programmatically and uses disposable Elasticsearch 8.17.4/9.0.1 and MongoDB 7/8 containers. Use only trusted packages. Set `DORY_TEST_MILLION=1` to seed one million documents per Elasticsearch version and check 10,200 distinct hits across pages. Test actual cloud networking, Web administrator/member flows and Desktop key storage separately before production rollout.

## Shared SSH and TLS

For an HTTP driver, set `driver.httpEndpoint` to the key of its required endpoint URL field and set `minHostVersion` to `0.42.2` or later. Call the third argument's `network.fetch(url, options)` in both `test` and `open`. Save that function for subsequent driver requests. Requests use the configured endpoint's origin, and redirects are rejected. The host manages the SSH tunnel and TLS context for the connection.

Dory Desktop exposes SSH Tunnel and TLS/SSL in the connection form. In self-hosted Web the administrator sets these options on the remote source assignment. HTTPS uses standard certificate trust by default. TLS settings accept PEM text for an optional CA or a client certificate and private key. SSH uses password or private key authentication with the bastion's SHA256 host-key fingerprint. These settings are stored with the encrypted connection and are not passed in the driver's `config.remote`.
