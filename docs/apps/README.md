# Dory App Center

[English](guide/en/index.md) · [简体中文](guide/zh/index.md) · [日本語](guide/ja/index.md) · [Español](guide/es/index.md)

**Install a private app** · [English](local-install/en.md) · [简体中文](local-install/zh.md) · [日本語](local-install/ja.md) · [Español](local-install/es.md)

[Connect remote SQL data sources](remote-sql.md) · [Configure LanceDB Studio, S3 and MinIO](object-storage.md) · [Use Dory retrieval models](retrieval-ai.md)

## Maintaining public developer guides

Edit all four Markdown files under `guide/<locale>` together. The file stem is also the offline CLI topic ID. Keep the first paragraph as the page description. The first prompt and installation code blocks in `agent.md` and the first shell block in `quickstart.md` supply the App Center copy buttons.

Commit the guide or Skill source, then run `yarn apps:docs --stamp --website /path/to/getdory.dev --skills /path/to/skills`. This pins the source revision and digest, updates package links and App Center prompts, and exports standalone snapshots into the local site and Skills checkouts. Omit `--stamp` when only exporting unchanged content. Run the same command with `--check` instead of `--stamp` to compare copies. Review changes in each repository. Publication and signing are separate steps.

Use `node scripts/pack-app-kit.mjs /path/to/new-directory` to assemble the portable kit. The public CLI embeds the full reference. It never needs to fetch guides from GitHub.

The [Dory App API](api.md) supports two app types. A **data source** such as LanceDB Studio adds a driver and creates connections. A **connection app** such as [Log Viewer](connection-extensions.md) adds tools to existing connections. App Center shows each app's type, target databases and requested access. Create a project with the [Dory App Developer Kit](developer-kit.md). Developers working on the host can also read [Desktop development authentication](desktop-dev.md).

Desktop installs locally on macOS arm64. Self-hosted Web and Docker share one installation across organizations on a Linux x64 or arm64 server with glibc and Node 24 when explicitly enabled. Headless stays disabled. Each app ships a static export and can include a [TypeScript backend](guide/en/backend.md) compiled to JavaScript. A data source also ships its CommonJS driver and all runtime dependencies. The host never runs npm during installation.

Use the signed catalog channel for your Dory version. Update each app from **App Center** when a compatible release is available. Connection apps and directory drivers use API v1. [Remote data sources](remote-datasources.md) use API v2 and require a compatible host. Use a fresh test profile for development.

## Studio connections in Work

Select an enabled Elasticsearch Studio, MongoDB Studio or LanceDB Studio connection in the Work data source menu. Work can list tables, inspect a schema and read up to 20 rows per query using equality filters and column selection. Use an index name for Elasticsearch, `database.collection` for MongoDB and a table name for LanceDB.

To allow single-record inserts, updates and deletes, set `DORY_WORK_STUDIO_WRITE_IDS` to a comma-separated list of connection IDs in the Dory server environment and restart the server. Leave it unset for read-only access. Select **Ask before writing**. Each change requires a separate Work approval, including when the workspace allows full access. Read-only and full-access sessions cannot submit Studio changes. The approver needs write access to Work and the source, including SQL read and write permissions. The database account or local dataset must also permit writes.

Elasticsearch uses an exact string document ID. MongoDB uses string or integer IDs. For Elasticsearch and MongoDB, read the current document with `get_document` before requesting an update or deletion. Pass the returned version with the change. LanceDB writes require a local table and its current version. Updates and deletes also require the row ID returned by the query. Work requires the installed driver to declare its write methods. The host invokes them in the isolated driver process after approval. Completed cards show the source name, table, operation and affected row count. The Work model then calls a read-only tool bound to that approval. It receives only the comparison result. If model review is unavailable, Work displays the direct read-back result. A failed check never resubmits a write. LanceDB checks consecutive snapshots and reports ambiguous matches as unverified. If a result is uncertain, read back the record before taking further action.

## Try an app

For an unpublished `local.*` app, choose **Install from local files**. You can select a project with a completed `.dory/build`, a built folder, or a matching `.doryapp` package. See [private app installation](local-install/en.md) for native driver approval and manual updates.

1. Open **App Center** above **Settings**. Select an app card to review its publisher, release notes, screenshots and platform, or use **Install** directly on the card. Check the requested permissions and any native code notice first. Download progress changes to **Verifying**, **Installing** and **Finishing**. You can browse other apps during installation.
2. For standalone apps such as Web Data on Desktop, choose **Open** on the card or in its details. To use a separate directory, choose **New Connection** from the card menu. For a connection app, open its details, choose **Open** and select a compatible connection. For a data source, open its details and choose **New Connection**, or select the installed driver under **Type** in **Create Data Source**. Both show the driver’s fields in the same dialog. Enter the remote settings, or select a local directory on Desktop or an available server dataset on Web. Choose **Test** and **Create**.
3. Open the connection to enter its default view. The connection switcher shows its name and status. Choose a view or **Explorer** from the main sidebar to continue browsing the selected table. Choose **Workspace** in the switcher to return to the organization menu.
4. On Desktop or as a server administrator, use **Installed** to update, roll back, disable or uninstall. Reinstalling the same app with the same driver ID restores the connection. If the directory moved, use the connection card menu to select its replacement. Deleting a connection removes its reference and view state. The database files stay in place.

Directory drivers without a connection-bound backend can set `workspace.standalone` to `true` to support direct launch on Desktop. The host supplies a persistent directory scoped to the current user, organization and app under `userData/data/apps/standalone`. It keeps this data separate from user-created connections and retains it across updates and uninstall. The SDK receives a stable workspace identity for this session. It does not appear in the data source list. The existing local Web Data app and driver IDs enable direct launch for releases that predate the flag.

Desktop stores app metadata under `userData/data/apps/profiles/<user hash>`, with separate `registry.json`, `staging` and `installed/<app>/<version>` paths. Connections and view state live under `connections/<user hash>/<organization hash>.json` below the apps directory. The main process keeps directory paths in this owner-only file. Do not export it with app packages. Local storage is independent of the PGlite and Postgres connection tables.

## Enable server apps

Use one Dory instance with one writable installation directory. Docker enables App Center by default on Linux x64 and arm64. Direct Linux Web deployments require explicit opt-in. Back up the Dory database and installation volume before upgrading. The database holds the assignments, shared connections and private view state. The volume holds installed applications and the registry. Keep the datasets on a separate read-only mount. Run Dory as an unprivileged user with read access to those datasets. Only use reviewed native code. The driver processes isolate failures and run with the operating system permissions of the Dory service account.

### Native Web development on Apple Silicon

Run `yarn dev` with arm64 Node 24 from the repository root. App Center is enabled by default. Open the site on `localhost`, `127.0.0.1` or `[::1]` and sign in with a regular workspace account. Open **App Center** above **Settings** to install, update or uninstall catalog apps and local macOS builds. Keep the page open until installation finishes. All organizations on this development server share the installation.

Signed-in workspace members connecting directly from this Mac can manage app packages without a platform administrator. Connections belong to the active organization. For connections they can read, members can also enable or disable app backends, approve methods and storage, configure and test external services, bind or remove credentials, and grant or revoke shared access without an administrator. Connection, export and personal consent checks still apply. Local native drivers still require enabling native trust and approving the individual build. To disable App Center, set `DORY_APPS_ENABLED=false` in `apps/web/.env.development.local`.

The development server uses the signed official v5 catalog when no catalog URL or key is configured. It accepts macOS arm64 packages, including local Desktop builds. It serves their assets under the Web sandbox's versioned path and keeps Web permissions and organization assignments. Storage defaults to `apps/web/localdata/apps`. For directory drivers, point `DORY_APP_DATA_ROOT` at a separate absolute directory containing test datasets. Production Web deployments still require Linux.

### Docker Compose

Start with the regular [Compose configuration](../../docker-compose.env.example) and a Dory image built from this version. Set `BETTER_AUTH_URL` and `TRUSTED_ORIGINS` to the actual external origin, including any non-default port. Run `docker compose up -d` to start Dory with App Center. No additional Compose file or dataset mount is required for plugin installation or remote data sources.

Docker organization owners and admins can manage catalog and local apps without being listed as platform administrators. **Set `DORY_APPS_ENABLED=false` in the service environment file if you do not trust everyone who can create or administer an organization.** Installing, updating, disabling or removing plugins and changing native trust affect every organization on the instance. Native code runs with the service account's privileges.

Members with unrestricted source scope and the required connection permissions manage sources from **Data Sources**. Anonymous sessions cannot access server apps.

For optional platform administrators, set `DORY_PLATFORM_ADMIN_IDS` to comma-separated user IDs or use `DORY_PLATFORM_ADMIN_EMAILS` for verified email addresses. Use an image with a trusted catalog key or provide the Ed25519 **public** SPKI PEM in `DORY_APP_CATALOG_PUBLIC_KEY` and the trusted HTTPS URL in `DORY_APP_CATALOG_URL`. Escaped newlines in the public key are supported. Never deploy the signing key.

For local directory drivers only, set `DORY_DATASETS_DIR=/srv/dory-datasets` in the Compose environment file and create that directory before starting Compose. Each visible immediate child directory is a candidate database, for example `/srv/dory-datasets/products`. Avoid symbolic links, aliases and special files. Keep the root path and directory identities stable across container recreations. After moving a directory, select it again in the connection form.

```sh
docker compose -f docker-compose.yml -f docker-compose.apps.yml up -d
```

The [override](../../docker-compose.apps.yml) mounts the datasets under `/mnt/dory-datasets` read-only and uses the existing persistent volume for `/app/localdata/apps`. Changing only the mounted database contents does not require rebuilding the image.

### Direct Node deployment

Configure a platform administrator for production Web and use the same origin and trust settings. Mount the datasets read-only and configure the following values in the Dory service environment, alongside the usual database and auth configuration.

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

### Create and share a database connection

1. As a platform administrator or Docker organization owner or admin, open **App Center** and install the server package. Keep the initiating browser signed in until installation completes. It runs the hidden sandbox checks even when you browse another page in the workspace. If the browser cannot confirm readiness, the host discards the candidate and retains the previous version.
2. In the target organization, open **Data Sources** and choose **New Data Source**. Select the installed driver, enter its remote settings or choose a mounted database, then test and save. The first save binds a new mount to the current organization and driver. Testing alone leaves it unclaimed.
3. For team-specific mounts use `$DORY_APP_DATA_ROOT/.teams/<organization-id>/<database>`. In a multi-organization deployment, only users who can manage the App Center and create connections may claim unassigned top-level mounts. Previously assigned databases remain exclusive to their organization. Members need workspace, connection and data read permissions, unrestricted data source scope and connection creation permission.
4. Give readers the necessary workspace, connection and data read permissions. In the organization role settings, grant data source access by connection, tag or environment. New organizations can start with no sources granted to members. Platform administration alone grants no database access. Every driver call rechecks the login, organization, source policy and directory grant.

## Author an app

Start with the [Dory App API guide](api.md) and the [sample manifests](../../tests/fixtures/apps). Every local view and entry page needs an exported `index.html` and must complete the SDK handshake before querying data. The Kit sets the Web base path to `/dory-app/<manifest.id>/<manifest.version>`. Desktop uses `dory-app://` with an empty base path.

Web serves the export with a response-level sandbox and an `allow-scripts` iframe. A one-use challenge binds the SDK port to the embedding window and frame. Use the SDK for data and state. Direct requests, cookies and same-origin DOM access are unavailable to a sandboxed view.

For a data source, export an `AppDriver` from the packaged CommonJS entry. Desktop uses an Electron utility process per app version. Web forks a Node process per organization, app and version. Bundle matching GNU native modules on Linux. Native code runs with local OS privileges. Review every driver and dependency before signing.

To display a driver logo, include a static PNG at `assets/icon.png` in the signed package. The image must be at most 256 × 256 pixels and 32 KiB. A square icon with a transparent background works well in both themes. Dory reads this optional asset offline, with no manifest or catalog changes.

## Inherit the workspace theme

Apps built with `@getdory/app-sdk` automatically receive the host's [public theme variables](../../packages/app-sdk/src/theme.ts) on the iframe document root. Use these names in the app's own CSS. Give each property a fallback for standalone previews. Dory sends resolved colors and sizes over the authenticated channel when the app connects and when the palette, mode or scale changes.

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

Use `--primary` for the user's chosen color. Dory reserves `--accent` for neutral surfaces. For charts or other programmatic drawing, read `context.themeTokens` and subscribe with `dory.app.onThemeChange((mode, tokens) => …)`. A color change can leave the light or dark mode unchanged. The token map is optional. Call the returned unsubscribe function on teardown. The SDK restores prior inline values on disposal.

## Publish a reviewed catalog

Desktop and Docker builds consume the public Ed25519 SPKI PEM in `DORY_APP_CATALOG_PUBLIC_KEY` and the HTTPS URL in `DORY_APP_CATALOG_URL`. Configure these as GitHub Actions variables in the appropriate distribution environment. The URL defaults to `https://github.com/dorylab/dory-apps/releases/latest/download/catalog-v3.json`. If the public v3 index has not been published, Dory loads the signed v2 index. Without a key, the build disables catalog installation. Desktop key changes require a new host build. Web operators can override the server trust configuration at launch. Keep private keys outside Dory.

The [public release](https://github.com/dorylab/dory-apps/releases/latest) carries independently signed schema 2 channels. Official builds use `catalog-v5.json` and `catalog-media-v5.json` with the existing public key in `DORY_APP_CATALOG_V4_PUBLIC_KEY`. The v5 channel includes apps that declare `driver.work`. Older hosts reject this manifest field. Preserve `catalog.json`, `catalog-v2.json` and `catalog-v4.json`, their media and their signatures byte for byte.

The official v5 and v4 channels accept the pre-rotation key only when reopening installed releases from revisions 1–5. The catalog cache and fresh downloads require the current signature. Custom catalogs retain their configured trust settings.

Publish reviewed updates through the [App Center workflow](https://github.com/dorylab/dory-apps/actions/workflows/catalog.yml). Verify the release checksums and channel signatures before rolling out host builds.

A separate legacy update requires explicit user approval, compatibility with the legacy protocol and successful validation on Dory 0.40.0. Start from the verified legacy catalog and media index. Merge only the approved app entries and corresponding media, preserving every other entry and existing release asset. Advance the legacy revision in both documents and sign each independently. Verify both signatures and the resulting catalog on 0.40.0 before publication.

The steps below use the original filenames for custom catalogs.

1. Build the app in its own repository. Stage `dory.manifest.json`, `frontend/out` and optional `assets`. Include `driver` only for data sources. Apps with a backend include `backend/index.js` and `backend/contract.json` outside the public export. Use a gzip tar archive with the `.doryapp` extension and only regular files and directories. Never include links or installer scripts.
2. Create a catalog entry matching the manifest, API version, type, platform and architecture. A data source entry must match the driver ID, name, capabilities and methods. A connection app entry must match the target drivers and permissions. When supplied, the backend declaration must match the manifest, including per-method permissions and named services. Bind the compressed size and SHA-256. Compute `contentSha256` over UTF-8 lines, sorted by relative POSIX file path using JavaScript string order. Each line is `JSON.stringify([path, lowercaseFileSha256]) + '\n'`. Omit directories. The host rechecks these bytes during recovery, re-enable and rollback.
3. Publish the immutable archive and screenshots to their reviewed release URLs. Merge the entry into the schema 2 catalog. For backend apps include the runtime and ABI in the backend descriptor and set `contractSha256` to the SHA-256 of the exact packaged `backend/contract.json` bytes. Increase the positive integer revision and sign the exact catalog bytes using Ed25519. Distribute `catalog.json` and the detached base64 `catalog.json.sig` together. Preserve other publishers' entries and prior assets.
4. An update stages a second version and verifies any backend contract and startup, driver handshake, static assets and SDK readiness of every page before activation. Failures leave the previous version active. The Installed list and existing connections work without the online catalog.

### Publish App Center media

App Center artwork is signed separately from the package. Publish `catalog-media.json` and its detached base64 Ed25519 signature `catalog-media.json.sig` beside `catalog.json`, using the same signing key. The media document has `schemaVersion: 2`, a matching catalog `revision`, and an `apps` array. For a shared catalog, combine the publishers’ `media-entry.json` records before signing the final bytes.

App Center shows the last verified catalog immediately and checks for updates after 15 minutes. Refresh checks both signed documents immediately. The desktop profile or self-hosted App Host stores the signed documents and up to 100 MiB of recently viewed screenshots under `catalog-cache`. Previously viewed details remain available when the catalog provider is unreachable. Web users still need a connection to their Dory server. Use immutable image URLs for PNG, JPEG, WebP or GIF previews up to 8 MiB each. The server fetches public HTTPS images on port 443 over IPv4. Desktop follows redirects within the original origin and from GitHub to its release CDN.

Each record contains the release `id`, the exact package `sha256`, an optional `icon` (raw base64 of the same static PNG), and an ordered `screenshots` array of up to 12 distinct public HTTPS URLs. The signed index is limited to 4 MiB. Use sample data for previews. Dory loads screenshots on the detail page and prefers installed logos offline. Missing or invalid media leaves the original catalog and its single preview usable.

## Run acceptance

See the [signed compatibility probe](native-probe.md) for the initial platform check. Use Node 24 and an isolated worktree. In a separate Studio checkout, follow its README for dependency installation, create two disposable databases and build the platform candidate. The Desktop harness generates test updates in its temporary profile.

```sh
export STUDIO=/path/to/lancedb-studio
(
    cd "$STUDIO"
    npm run setup:driver
    npm run fixtures
    node --input-type=module -e "import { createFixture } from './fixtures/create.mjs'; await createFixture(process.cwd() + '/fixtures', 'secondary', 1000)"
    npm run build -- --target desktop
    npm run package -- --target desktop --output dist/rc-v2/darwin-arm64
)
yarn install --immutable
DORY_CONTRACT_APP="$STUDIO" yarn workspace @getdory/app-protocol test
yarn workspace @getdory/app-sdk test
node --import tsx --test scripts/acceptance/app-{manager,storage}.test.mjs
(cd apps/web && yarn tsx --test scripts/tests/{app-catalog,app-navigation,desktop-auth-proxy-signout}.test.ts)
yarn workspace web run typecheck
yarn workspace web run lint
NEXT_PUBLIC_DORY_INSTANT_NAVIGATION=true yarn test:e2e tests/e2e/{app-platform,workspace-navigation,local-database-creation,instant-navigation}.spec.ts --project=chromium --workers=1
```

For Linux acceptance, run `npm run package -- --target web --output "dist/rc-v2/linux-$(node -p process.arch)"` in the Studio checkout on the target platform. This creates the archive and `catalog-entry.json`. The [workflow](../../.github/workflows/app-platform.yml) includes the build commands. The smoke test creates and removes a disposable Compose project with a temporary HTTPS catalog, PostgreSQL and sample databases.

```sh
yarn workspace @dory/app-host test
yarn playwright install chromium firefox webkit
node --import tsx --test scripts/acceptance/app-frame.test.mjs
(cd apps/web && yarn tsx --test scripts/tests/{app-server,role-source-access}.test.ts)
docker pull postgres:17-alpine
docker build -t dory-app-center:local-check .
node --import tsx scripts/acceptance/app-web-smoke.mjs "$STUDIO" "$STUDIO/fixtures/data"
```

For signed tests, select an authorized macOS Developer ID Application identity. The test key generator writes a fresh pair under ignored `.tmp` and refuses to overwrite an existing pair. Use only this disposable host for the tests. Never distribute a build that trusts the test key.

```sh
export DORY_RUNTIME=desktop NEXT_PUBLIC_DORY_RUNTIME=desktop DB_TYPE=pglite DORY_BUILD_ARCH=arm64
node scripts/acceptance/app-test-key.mjs
yarn electron:standalone
DORY_APP_CATALOG_PUBLIC_KEY="$(cat .tmp/p0-ed25519.pub)" yarn electron:compile
node_modules/.bin/electron scripts/acceptance/app-runtime-smoke.mjs "$STUDIO"
node_modules/.bin/electron scripts/acceptance/app-health-smoke.mjs "$STUDIO/.dory/build"
SKIP_NOTARIZE=1 yarn workspace dory exec electron-builder --config electron-builder.mjs -c.forceCodeSigning=true --mac --arm64 --dir --publish never
node --import tsx scripts/acceptance/app-workspace-smoke.mjs "$STUDIO" apps/electron/dist/mac-arm64/Dory.app
node scripts/acceptance/app-composed-sql.mjs apps/electron/dist/mac-arm64/Dory.app
```

Append `--preview` to the workspace smoke command to pause in the gallery. Press Enter in the terminal to resume or quit the app to finish the preview. This mode uses fixtures/data and deletes its temporary profile on exit.

The workspace harness uses a unique desktop profile, an ephemeral signed HTTPS catalog fixture and controlled directory selections. A single reload simulates a failed connection list while the real session supplies the sidebar. The run also switches between two databases with identical table names and distinct records. It exercises the actual UI, authorization, installer, SDK, native driver and database. It checks live palette and light/dark changes against the native sidebar while keeping the same iframe, gallery selection and scroll position. It checks the executable and app.asar fingerprint, strict code signature and fixture file hashes across an update and restart. Screenshots go to `.tmp/workspace-test`. Guest sign-in may require network access. This harness does not exercise public release hosting or notarization.

The [CI workflow](../../.github/workflows/app-platform.yml) runs the memory contracts on pull requests. Its manual signed job requires the beta signing credentials and reviewed 40-character commits in `DORY_STUDIO_TEST_REVISION` and `DORY_DISCOVER_TEST_REVISION`. See [joint acceptance](connection-extensions.md#acceptance) for local checks with both apps. It signs the test host before checking out external code and publishes no artifacts.
