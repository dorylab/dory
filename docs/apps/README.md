# Dory App Center

[Connection extensions and Discover](connection-extensions.md) use Host API 2 to add pages to existing connections. The data source setup below covers Host API 1. For local development, see [Desktop development authentication](desktop-dev.md).

Host API 1 supports reviewed native apps on macOS arm64 Desktop and on a single self-hosted Linux x64 or arm64 server with glibc and Node 24. Desktop installs locally. Self-hosted Web and Docker share one installation across organizations when explicitly enabled. Headless stays disabled. The host never installs npm dependencies for an app. Each app ships a static export, its CommonJS driver and all runtime dependencies.

## Try an app

1. Open **App Center** above **Settings**. Select an app card to review its publisher, release notes, screenshots and platform, or use **Install** directly on the card. Check the native code notice first. Download progress changes to **Verifying**, **Installing** and **Finishing**. You can browse other apps during installation.
2. A checkmark on the card shows that the app is installed. Open its details and choose **New Connection**, or select the installed driver under **Type** in **Create Data Source**. Both show the driver’s fields in the same dialog. Pick an existing local directory on Desktop or a database assigned to your organization on Web, then choose **Test** and **Create**.
3. Open the connection to enter its default view. The connection switcher shows its name and status. Choose a view or **Explorer** from the main sidebar to continue browsing the selected table. Choose **Workspace** in the switcher to return to the organization menu.
4. On Desktop or as a server administrator, use **Installed** to update, roll back, disable or uninstall. Reinstalling the same app with the same driver ID restores the connection. If the directory moved, use the connection card menu to select its replacement. Deleting a connection removes its reference and view state. The database files stay in place.

Desktop stores app metadata under `userData/data/apps/profiles/<user hash>`, with separate `registry.json`, `staging` and `installed/<app>/<version>` paths. Connections and view state live under `connections/<user hash>/<organization hash>.json` below the apps directory. The main process keeps directory paths in this owner-only file. Do not export it with app packages. Local storage is independent of the PGlite and Postgres connection tables.

## Enable server apps

Use one Dory instance with one writable installation directory. This feature is off by default. Back up the Dory database and installation volume before upgrading. The database holds the assignments, shared connections and private view state. The volume holds installed applications and the registry. Keep the datasets on a separate read-only mount. Run Dory as an unprivileged user with read access to those datasets. Only use reviewed native code. The driver processes isolate failures and run with the operating system permissions of the Dory service account.

### Docker Compose

Start with the regular [Compose configuration](../../docker-compose.env.example) and a Dory image built from this version. Set `BETTER_AUTH_URL` and `TRUSTED_ORIGINS` to the actual external origin, including any non-default port. In the Compose environment file, set the following values.

```dotenv
DORY_DATASETS_DIR=/srv/dory-datasets
DORY_PLATFORM_ADMIN_IDS=replace-with-dory-user-id
```

Use comma-separated Dory user IDs, or set `DORY_PLATFORM_ADMIN_EMAILS` for accounts with verified email addresses. Anonymous sessions cannot access server apps. Without an administrator, nobody can install packages or change assignments. Use an image with a trusted catalog key or provide the Ed25519 **public** SPKI PEM in `DORY_APP_CATALOG_PUBLIC_KEY` and the trusted HTTPS URL in `DORY_APP_CATALOG_URL`. Escaped newlines in the public key are supported. Never deploy the signing key.

Create the datasets directory before starting Compose. Each visible immediate child directory is a candidate database, for example `/srv/dory-datasets/products`. Avoid symbolic links, aliases and special files. Keep the root path and directory identities stable across container recreations. Replacing or moving a directory requires fresh assignment.

```sh
docker compose -f docker-compose.yml -f docker-compose.apps.yml up -d
```

The [override](../../docker-compose.apps.yml) enables the feature, mounts the datasets under `/mnt/dory-datasets` read-only and uses the existing persistent volume for `/app/localdata/apps`. Changing only the mounted database contents does not require rebuilding the image.

### Direct Node deployment

Use the same administrator, origin and trust settings. Mount the datasets read-only and configure the following values in the Dory service environment, alongside the usual database and auth configuration.

```sh
export DORY_RUNTIME=web NEXT_PUBLIC_DORY_RUNTIME=web
export DORY_APPS_ENABLED=true
export DORY_APP_DATA_ROOT=/mnt/dory-datasets
export DORY_APPS_STORAGE_DIR=/var/lib/dory/apps
yarn install --immutable
yarn build
POSTGRES_MIGRATIONS_DIR="$PWD/packages/database/src/postgres/migrations" node apps/web/dist-scripts/bootstrap.mjs
yarn workspace web start
```

The build uses Bun to bundle the database bootstrap. Both PostgreSQL and PGlite include the app migrations. Use a persistent `PGLITE_DB_PATH` for PGlite. Node starts the bundled App Host automatically. Keep the storage directory private, writable and disjoint from the database mount. The host takes an exclusive writer lock and listens on a private Unix socket at `run/host.sock` under that directory. No additional public port is needed. Deploy one Next server per volume.

### Assign and share a database

1. As a platform administrator, open **App Center** and install the server package. Keep the initiating browser signed in until installation completes. It runs the hidden sandbox checks even when you browse another page in the workspace. If the browser cannot confirm readiness, the host discards the candidate and retains the previous version.
2. Under **Data directories**, select the database, set a display name, select the installed app and assign one organization. To revoke, select **Unassigned**. Reassignment invalidates the previous grant and its sessions. Old connections stay unavailable. Their history stays with the old organization.
3. In the target organization, a member with connection creation, workspace and data read permissions and unrestricted data source scope can create a shared connection. Select the assigned name, test and save. Users with restricted scope cannot create duplicates or rebind connections.
4. Give readers the necessary workspace, connection and data read permissions. In the organization role settings, grant data source access by connection, tag or environment. New organizations can start with no sources granted to members. Platform administration alone grants no database access. Every driver call rechecks the login, organization, source policy and directory grant.

## Author an app

Use the versioned [manifest and driver types](../../packages/app-protocol/src/index.ts), [browser SDK](../../packages/app-sdk/src/index.ts) and [two memory manifests](../../tests/fixtures/apps/memory). The driver exports an `AppDriver`. Desktop uses an Electron utility process per app version. Web forks a Node process per organization, app and version. For a Linux package, bundle the matching GNU native modules and use SDK 0.2.0 or newer. Set the Next static export's build-time `basePath` to `/dory-app/<manifest.id>/<manifest.version>`. Desktop continues to use `dory-app://` and an empty base path.

Web serves the export on the Dory origin with a response-level sandbox and an `allow-scripts` iframe. A one-use challenge binds the SDK port to the embedding window and frame. Use the SDK for data and state. Direct requests, cookies and same-origin DOM access are unavailable to a sandboxed view. Set `workspace.mode` to `composed` for data sources. Dory displays authorized views in manifest order in its main sidebar. The plugin supplies the resource panel and content. For legacy v1 drivers declaring `full`, the SDK context reports `composed` without modifying the signed manifest. Remove any hard-coded navigation when publishing an update. Each local view and the entry page must have an exported `index.html` and complete the handshake even without data access.

To display a driver logo, include a static PNG at `assets/icon.png` in the signed package. The image must be at most 256 × 256 pixels and 32 KiB. A square icon with a transparent background works well in both themes. Dory reads this optional asset offline, with no manifest or catalog changes.

```ts
import { createDoryApp } from '@dory/app-sdk';

const app = await createDoryApp();
await app.ready();
const context = await app.getContext();
const tables = await app.catalog.listTables();
const table = tables.find(name => name === context.state.table) ?? tables[0];
if (table) {
    const columns = await app.catalog.describeTable(table);
    const page = await app.data.scan({ table, columns: columns.slice(0, 3).map(column => column.name) });
    await app.workspace.saveViewState({ table, nextOffset: page.nextOffset });
}
```

Save the current table under `state.table` when first selected and whenever it changes. Dory carries this value in the view URL, including links to and from Explorer. The host returns the saved view state on the same table. A link to a different table starts with just `{ table }` to avoid reusing an unrelated record or offset. Keep view state scoped to the current connection.

Dispose of the SDK instance on unmount. Pass an abort signal to cancel a request. Store up to 16 KiB of JSON per view. A scan defaults to 50 rows with a limit of 200 rows and 4 MiB per message. Use projected columns and the returned `nextOffset` since a page may end early. The v1 bridge transports structured-clone records. Large media should be read on demand.

The parent checks the frame, per-session origin and message schema. The main process resolves the authenticated desktop organization and permissions with its local Next service on each operation. Only negotiated read capabilities and declared methods are callable. SQL Console is limited to built-in SQL connections. The composed SQL fixture binds to the real DuckDB demo for acceptance. Native code runs with local OS privileges in a separate process. Review every driver and dependency before signing.

## Inherit the workspace theme

Apps built with `@dory/app-sdk` 0.1.1 or newer automatically receive the host's [public theme variables](../../packages/app-sdk/src/theme.ts) on the iframe document root. Use these names in the app's own CSS. Give each property a fallback for older hosts. Dory sends resolved colors and sizes over the authenticated channel when the app connects and when the palette, mode or scale changes.

```css
:root {
    font-size: var(--app-font-size, 16px);
}
.action {
    color: var(--primary-foreground, ButtonText);
    background: var(--primary, ButtonFace);
    border-radius: var(--radius, 0.625rem);
}
.row[aria-selected='true'] {
    background: color-mix(in oklab, var(--primary, Highlight) 12%, var(--background, Canvas));
}
```

Use `--primary` for the user's chosen color. Dory reserves `--accent` for neutral surfaces. For charts or other programmatic drawing, read `context.themeTokens` and subscribe with `app.onThemeChange((mode, tokens) => …)`. A color change can leave the light or dark mode unchanged. The token map is optional in v1. Call the returned unsubscribe function on teardown. The SDK restores prior inline values on disposal.

Apps that bundle an older SDK continue to receive light and dark events. Rebuild them with the updated SDK to inherit the palette. Existing signed archives stay unchanged.

## Publish a reviewed catalog

Desktop and Docker builds consume the public Ed25519 SPKI PEM in `DORY_APP_CATALOG_PUBLIC_KEY` and the HTTPS URL in `DORY_APP_CATALOG_URL`. Configure these as GitHub Actions variables in the appropriate distribution environment. The URL defaults to `https://github.com/dorylab/dory-apps/releases/latest/download/catalog.json`. Without a key, the build disables catalog installation. Desktop key changes require a new host build. Web operators can override the server trust configuration at launch. Keep private keys outside Dory.

1. Build the app in its own repository. Stage `dory.manifest.json`, `frontend/out`, `driver` and optional `assets`. Use a gzip tar archive with the `.doryapp` extension and only regular files and directories. Never include links or installer scripts.
2. Create a catalog entry matching the manifest, host API, platform and architecture. Bind the compressed size and SHA-256. Compute `contentSha256` over UTF-8 lines, sorted by relative POSIX file path using JavaScript string order. Each line is `JSON.stringify([path, lowercaseFileSha256]) + '\n'`. Omit directories. The host rechecks these bytes during recovery, re-enable and rollback.
3. Publish the immutable archive and screenshots to their reviewed release URLs. Keep the v1 `screenshot` URL for older clients. Merge the entry into the complete catalog. Increase the positive integer revision and sign the exact catalog bytes using Ed25519. Distribute `catalog.json` and the detached base64 `catalog.json.sig` together. Preserve other publishers' entries and prior assets.
4. An update stages a second version and verifies the driver handshake, static assets and SDK readiness of every page before activation. Failures leave the previous version active. The Installed list and existing connections work without the online catalog.

### Publish App Center media

Leave the strict v1 catalog and package unchanged when adding artwork to an existing release. Publish `catalog-media.json` and its detached base64 Ed25519 signature `catalog-media.json.sig` beside `catalog.json`, using the same signing key. The media document has `schemaVersion: 1`, a matching catalog `revision`, and an `apps` array. For a shared catalog, combine the publishers’ `media-entry.json` records before signing the final bytes.

Each record contains the release `id`, the exact package `sha256`, an optional `icon` (raw base64 of the same static PNG), and an ordered `screenshots` array of up to 12 distinct public HTTPS URLs. The signed index is limited to 4 MiB. Use sample data for previews. Dory loads screenshots on the detail page and prefers installed logos offline. Missing or invalid media leaves the original catalog and its single preview usable.

## Run acceptance

See the [signed compatibility probe](native-probe.md) for the initial platform check. Use Node 24 and an isolated worktree. In a separate Studio checkout, follow its README for dependency installation, generate fresh A/B fixtures and build the frontend. Create test releases from that same export.

```sh
export STUDIO=/path/to/lancedb-studio
(
    cd "$STUDIO"
    npm run fixtures
    npm run build
    npm run pack:app -- --version 0.1.3 --mode full
    npm run pack:app -- --version 0.1.4 --mode full
    npm run pack:app -- --version 0.1.6
    npm run pack:app -- --version 0.2.0
)
yarn install --immutable
DORY_CONTRACT_APP="$STUDIO" yarn workspace @dory/app-protocol test
yarn workspace @dory/app-sdk test
node --import tsx --test scripts/acceptance/app-{manager,storage}.test.mjs
(cd apps/web && yarn tsx --test scripts/tests/{app-catalog,app-navigation,desktop-auth-proxy-signout}.test.ts)
yarn workspace web run typecheck
yarn workspace web run lint
NEXT_PUBLIC_DORY_INSTANT_NAVIGATION=true yarn test:e2e tests/e2e/{app-platform,workspace-navigation,local-database-creation,instant-navigation}.spec.ts --project=chromium --workers=1
```

For Linux acceptance, build the Studio package for the matching architecture into `$STUDIO/dist/artifacts/studio-linux-$(node -p process.arch)` with its `entry.json`. The [workflow](../../.github/workflows/app-platform.yml) includes the build commands. The smoke test creates and removes a disposable Compose project with a temporary HTTPS catalog, PostgreSQL and sample databases.

```sh
yarn workspace @dory/app-host test
yarn playwright install chromium firefox webkit
node --import tsx --test scripts/acceptance/app-frame.test.mjs
(cd apps/web && yarn tsx --test scripts/tests/{app-server,role-source-access}.test.ts)
docker pull postgres:17-alpine
docker build -t dory-app-center:local-check .
node scripts/acceptance/app-web-smoke.mjs "$STUDIO" "$STUDIO/.tmp/fixtures"
```

For signed tests, select an authorized macOS Developer ID Application identity. The test key generator writes a fresh pair under ignored `.tmp` and refuses to overwrite an existing pair. Use only this disposable host for the tests. Never distribute a build that trusts the test key.

```sh
export DORY_RUNTIME=desktop NEXT_PUBLIC_DORY_RUNTIME=desktop DB_TYPE=pglite DORY_BUILD_ARCH=arm64
node scripts/acceptance/app-test-key.mjs
yarn electron:standalone
DORY_APP_CATALOG_PUBLIC_KEY="$(cat .tmp/p0-ed25519.pub)" yarn electron:compile
node_modules/.bin/electron scripts/acceptance/app-runtime-smoke.mjs "$STUDIO"
node_modules/.bin/electron scripts/acceptance/app-health-smoke.mjs "$STUDIO"
SKIP_NOTARIZE=1 yarn workspace dory exec electron-builder --config electron-builder.mjs -c.forceCodeSigning=true --mac --arm64 --dir --publish never
node scripts/acceptance/app-workspace-smoke.mjs "$STUDIO" apps/electron/dist/mac-arm64/Dory.app
node scripts/acceptance/app-composed-sql.mjs apps/electron/dist/mac-arm64/Dory.app
```

Append `--preview` to the workspace smoke command to pause in the gallery. Press Enter in the terminal to resume or quit the app to finish the preview. This mode uses fixture A and deletes its temporary profile on exit.

The workspace harness uses a unique desktop profile, an ephemeral signed HTTPS catalog fixture and controlled directory selections. A single reload simulates a failed connection list while the real session supplies the sidebar. The run also switches between two databases with identical table names and distinct records. It exercises the actual UI, authorization, installer, SDK, native driver and database. It checks live palette and light/dark changes against the native sidebar while keeping the same iframe, gallery selection and scroll position. It checks the executable and app.asar fingerprint, strict code signature and fixture file hashes across an update and restart. Screenshots go to `.tmp/workspace-test`. Guest sign-in may require network access. This harness does not exercise public release hosting or notarization.

The [CI workflow](../../.github/workflows/app-platform.yml) runs the memory contracts on pull requests. Its manual signed job requires the beta signing credentials and `DORY_STUDIO_TEST_REVISION` set to the reviewed 40-character commit of the independent Studio repository. It signs the test host before checking out external code and publishes no artifacts.
