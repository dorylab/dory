// Usage: node --import tsx scripts/acceptance/app-web-smoke.mjs /path/to/lancedb-studio [/path/to/sample-root]
// Set DORY_WEB_TEST_RETRIEVAL=1 after running npm run retrieval in Studio for a dedicated AI round trip.
// For Databend, pass /path/to/databend-studio to test its dist/review catalog or set DORY_STUDIO_TEST_PACKAGE to a single-platform build directory.
// Set DORY_TEST_DATABEND_ENDPOINT (reachable from the app container), DORY_TEST_DATABEND_USER
// and DORY_TEST_DATABEND_PASSWORD for a disposable Databend account with DDL privileges.
// To exercise a two-app catalog, also pass /path/to/discover and optionally the build folder under dist/.
// Set DORY_DISCOVER_TEST_UPDATE_PACKAGE to a packaged update directory to exercise an actual version upgrade.
// DORY_WEB_TEST_LEGACY_CARD=1 selects the connection-app card layout in Dory 0.40.0.
// Uses platform packages from the local kit and a disposable signed catalog.
// Requires local DORY_WEB_TEST_IMAGE and postgres:17-alpine images, Chromium, openssl and Docker Compose.
// Set DORY_WEB_TEST_BROWSER to chromium (default), firefox or webkit.
// Each run uses its own Compose project, disposable database and TLS catalog, with no published catalog port.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { chmod, cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { extractArchive, verifyManifest } from '@dory/app-host/manager/archive';
import { compareVersions } from '@dory/app-host/manager/catalog';
import { chromium, expect, firefox, webkit } from '@playwright/test';
import { candidate } from './discover-release.mjs';

const retrieval = process.env.DORY_WEB_TEST_RETRIEVAL === '1';
const browserName = process.env.DORY_WEB_TEST_BROWSER || 'chromium';
assert.ok(['chromium', 'firefox', 'webkit'].includes(browserName), 'Expected chromium, firefox or webkit');

const repo = fileURLToPath(new URL('../../', import.meta.url));
const studio = resolve(process.argv[2] || '../lancedb-studio');
const image = process.env.DORY_WEB_TEST_IMAGE || 'dory-app-center:local-check';
const architecture = execFileSync('docker', ['image', 'inspect', image, '-f', '{{.Architecture}}'], { encoding: 'utf8' }).trim();
const arch = architecture === 'amd64' ? 'x64' : architecture;
const discover = process.argv[4] ? await import('./discover-web.mjs') : null;
const discoverBuild = discover && resolve(process.argv[4], 'dist', process.argv[5] || 'rc-v2');
const { id: studioId } = JSON.parse(await readFile(join(studio, 'dory.manifest.json'), 'utf8'));
assert.ok(['dory.lancedb-studio', 'dory.databend-studio'].includes(studioId), 'Expected a Studio datasource');
const databend = studioId === 'dory.databend-studio' ? await import('./databend-web.mjs') : null;
const review = databend && !process.env.DORY_STUDIO_TEST_PACKAGE;
const pkg = process.env.DORY_STUDIO_TEST_PACKAGE || join(studio, review ? 'dist/review' : 'dist/rc-v2/linux-' + arch);
const { entry } = await candidate(studio, studioId, pkg, arch, 'linux', review ? 'catalog-v3.json' : 'catalog-entry.json');
const logs = discover && (await candidate(resolve(process.argv[4]), 'dory.discover', discoverBuild, arch, 'linux'));
const extension = logs?.entry;
const appId = entry.id;
const project = 'dory-apps-' + randomBytes(6).toString('hex');
const scratch = await realpath(await mkdtemp(join(tmpdir(), project + '-')));
const datasets = join(scratch, 'datasets');
const catalog = join(scratch, 'catalog');
const environment = join(scratch, 'test.env');
const override = join(scratch, 'compose.json');
const secret = () => randomBytes(32).toString('hex');
const port = await new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
        const { port } = server.address();
        server.close(() => resolve(port));
    });
});
const origin = 'http://127.0.0.1:' + port;
let admin = '';
let created = false;
let browser;
let publishUpdate;
const compose = (...args) => {
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(COMPOSE_|POSTGRES_|BETTER_AUTH_|TRUSTED_ORIGINS|DS_SECRET_KEY|DORY_)/.test(key)));
    return execFileSync(
        'docker',
        ['compose', '--project-name', project, '--env-file', environment, '-f', 'docker-compose.yml', '-f', 'docker-compose.apps.yml', '-f', override, ...args],
        {
            cwd: repo,
            encoding: 'utf8',
            env: { ...env, DORY_TEST_ADMIN: admin },
            stdio: ['ignore', 'pipe', 'inherit'],
            timeout: 120000,
        },
    );
};

async function prepareDatasets() {
    const { createFixture } = await import(pathToFileURL(join(studio, 'fixtures/create.mjs')).href);
    if (retrieval) {
        await cp(join(studio, 'fixtures/retrieval/data'), join(datasets, 'A'), { recursive: true });
        await mkdir(join(scratch, 'ai'));
        for (const file of ['retrieval-server.mjs', 'retrieval-models.mjs', 'retrieval-embeddings.json']) await cp(join(studio, 'fixtures', file), join(scratch, 'ai', file));
    } else if (process.argv[3]) await cp(resolve(process.argv[3]), join(datasets, 'A'), { recursive: true });
    else await createFixture(datasets, 'A', 0);
    await createFixture(datasets, 'B', 1000);
    if (discover) await discover.createLogs(datasets);
}

async function prepare() {
    await mkdir(catalog);
    if (databend) await mkdir(datasets);
    else await prepareDatasets();
    const url = 'https://catalog:8443/';
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    const signed = async (name, apps, revision) => {
        const data = Buffer.from(JSON.stringify({ schemaVersion: 2, revision, apps }));
        await writeFile(join(catalog, name), data);
        await writeFile(join(catalog, name + '.sig'), sign(null, data, privateKey).toString('base64'));
    };
    const icon = await readFile(join(studio, 'assets/icon.png'), 'base64');
    const publish = async (directory, item, revision) => {
        const apps = [{ ...entry, url: url + 'package.doryapp', screenshot: undefined }];
        const media = [{ id: appId, sha256: entry.sha256, icon, screenshots: [] }];
        if (item) {
            const file = 'discover-' + revision + '.doryapp';
            await cp(join(directory, new URL(item.url).pathname.split('/').at(-1)), join(catalog, file));
            const unpacked = await mkdtemp(join(scratch, 'discover-'));
            await extractArchive(join(catalog, file), unpacked, new AbortController().signal);
            const { icon } = await verifyManifest(unpacked, item);
            assert.ok(icon, 'Expected a packaged PNG icon');
            apps.push({ ...item, url: url + file, screenshot: undefined });
            media.push({ id: item.id, sha256: item.sha256, icon: icon.split(',')[1], screenshots: [] });
        }
        await signed('catalog.json', apps, revision);
        await signed('catalog-media.json', media, revision);
    };
    await publish(discoverBuild, extension, 1);
    if (discover) {
        publishUpdate = async () => {
            // Only rebuild when no real candidate is supplied. The version is
            // embedded in both the Web CSP and Vite asset base.
            const packaged = process.env.DORY_DISCOVER_TEST_UPDATE_PACKAGE;
            const directory = packaged || join(scratch, 'update');
            const version = extension.version.replace(/\d+$/, part => String(Number(part) + 1));
            if (!packaged) {
                execFileSync('npm', ['run', 'package', '--', '--target', 'web', '--version', version, '--output', directory], {
                    cwd: logs.project,
                    timeout: 180000,
                });
            }
            const { entry: update } = await candidate(logs.project, extension.id, directory, arch, 'linux');
            if (!packaged) assert.equal(update.version, version);
            assert.ok(compareVersions(update.version, extension.version) > 0, 'Expected a newer connection app');
            await publish(directory, update, 2);
            return update;
        };
    }
    execFileSync(
        'openssl',
        ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'key.pem', '-out', 'cert.pem', '-subj', '/CN=catalog', '-addext', 'subjectAltName=DNS:catalog', '-days', '1'],
        { cwd: catalog, stdio: 'ignore' },
    );
    await chmod(join(catalog, 'key.pem'), 0o644);
    await writeFile(
        join(catalog, 'serve.mjs'),
        `
        import { createReadStream, readFileSync } from 'node:fs';
        import { createServer } from 'node:https';
        createServer({ key: readFileSync('/catalog/key.pem'), cert: readFileSync('/catalog/cert.pem') }, (req,res) => {
            if (req.url === '/package.doryapp') return createReadStream('/package.doryapp').pipe(res);
            if (req.url === '/discover-1.doryapp' || req.url === '/discover-2.doryapp') return createReadStream('/catalog' + req.url).pipe(res);
            if (!/^\\/catalog(-media)?\\.json(\\.sig)?$/.test(req.url)) return res.writeHead(404).end();
            res.end(readFileSync('/catalog' + req.url));
        }).listen(8443);
    `,
    );
    const env = {
        DORY_IMAGE: image,
        DORY_ENV_FILE: environment,
        DORY_HTTP_PORT: '127.0.0.1:' + port,
        DORY_DATASETS_DIR: datasets,
        POSTGRES_USER: 'dory',
        POSTGRES_PASSWORD: secret(),
        POSTGRES_DB: 'dory',
        BETTER_AUTH_URL: origin,
        TRUSTED_ORIGINS: origin,
        BETTER_AUTH_SECRET: secret(),
        DS_SECRET_KEY: randomBytes(32).toString('base64'),
        NEXT_PUBLIC_REQUIRE_EMAIL_VERIFICATION: 'false',
    };
    await writeFile(
        environment,
        Object.entries(env)
            .map(([k, v]) => k + '=' + v)
            .join('\n') + '\n',
        { mode: 0o600 },
    );
    await writeFile(
        override,
        JSON.stringify({
            services: {
                dory: {
                    platform: 'linux/' + architecture,
                    restart: 'no',
                    environment: {
                        DORY_APP_CATALOG_URL: url + 'catalog.json',
                        DORY_APP_CATALOG_PUBLIC_KEY: publicKey.export({ type: 'spki', format: 'pem' }),
                        NODE_EXTRA_CA_CERTS: '/tmp/test-ca.pem',
                        DORY_PLATFORM_ADMIN_IDS: '${DORY_TEST_ADMIN:-}',
                    },
                    volumes: [join(catalog, 'cert.pem') + ':/tmp/test-ca.pem:ro', ...(retrieval ? [join(scratch, 'ai') + ':/tmp/test-ai:ro'] : [])],
                },
                postgres: { restart: 'no' },
                catalog: {
                    platform: 'linux/' + architecture,
                    init: true,
                    image,
                    command: ['node', '/catalog/serve.mjs'],
                    volumes: [catalog + ':/catalog:ro', join(pkg, new URL(entry.url).pathname.split('/').at(-1)) + ':/package.doryapp:ro'],
                },
            },
        }),
    );
    compose('config', '--quiet');
}

async function start() {
    created = true;
    compose('up', '-d', '--pull', 'never', '--no-build', ...(admin ? ['--no-deps', '--force-recreate', 'dory'] : []));
    await expect
        .poll(
            async () =>
                fetch(origin + '/healthz', { signal: AbortSignal.timeout(2000) })
                    .then(r => r.ok)
                    .catch(() => false),
            { timeout: 120000 },
        )
        .toBe(true);
}

async function auth(context, operation, data) {
    const res = await context.request.post('/api/auth/' + operation, { headers: { origin }, data });
    assert.ok(res.ok(), operation + ' failed with HTTP ' + res.status());
    const body = await res.text();
    return body ? JSON.parse(body) : null;
}

async function signup(name) {
    const context = await browser.newContext({ baseURL: origin, locale: 'en-US', viewport: { width: 1440, height: 960 } });
    const email = name + '@example.test';
    const { user } = await auth(context, 'sign-up/email', { email, name, password: secret() });
    const [org] = await (await context.request.get('/api/auth/organization/list')).json();
    await auth(context, 'organization/set-active', { organizationId: org.id });
    return { context, user, org, email };
}

function apps({ context, user }, organizationId) {
    return async (resource, action, values = {}, status) => {
        const res = await context.request.post('/api/apps' + resource, {
            headers: { origin, 'x-dory-organization-id': organizationId, 'x-dory-user-id': user.id },
            data: { action, ...values },
        });
        const response = await res.json();
        assert.equal(res.status(), status ?? (resource === '/manage' ? 202 : 200), action + ' ' + (response.error ?? ''));
        return response.result;
    };
}

async function checkOrganizations(request, outside, org, otherOrg, directories, id) {
    const name = 'Product gallery';
    const { handle } = directories.find(d => d.label === 'B');
    const grant = { handle, appId, label: 'Test products' };
    await request('/directories', 'assign', { ...grant, version: 0, organizationId: otherOrg.id });
    await request('/connections', 'testConnection', { appId, handle }, 403);
    const { id: otherId } = await outside('/connections', 'saveConnection', { input: { appId, handle, name } });
    assert.deepEqual(
        (await outside('', 'list')).connections.map(c => c.id),
        [otherId],
    );
    assert.deepEqual(
        (await request('', 'list')).connections.map(c => c.id),
        [id],
    );
    const first = await request('/sessions', 'open', { id });
    const second = await outside('/sessions', 'open', { id: otherId });
    const read = (client, sessionId, status) =>
        client('/sessions', 'call', { sessionId, requestId: 'first-row', call: { method: 'scan', params: { table: 'products', columns: ['id'], limit: 1 } } }, status);
    assert.equal((await read(request, first.sessionId)).rows[0].id, 1);
    assert.equal((await read(outside, second.sessionId)).rows[0].id, 1001);
    const view = { sessionId: second.sessionId, viewId: 'datasets' };
    await outside('/state', 'setState', { ...view, state: { table: 'products', offset: 100 } });
    assert.equal((await outside('/state', 'getState', view)).offset, 100);
    await request('/directories', 'assign', { ...grant, version: 1, organizationId: org.id });
    await read(outside, second.sessionId, 409);
    assert.equal((await outside('', 'list')).connections.find(c => c.id === otherId).available, false);
    assert.equal((await read(request, first.sessionId)).rows[0].id, 1);
    const moved = await request('/connections', 'saveConnection', { input: { appId, handle, name: 'Transferred gallery' } });
    const { sessionId } = await request('/sessions', 'open', { id: moved.id });
    assert.equal((await read(request, sessionId)).rows[0].id, 1001);
    assert.deepEqual(await request('/state', 'getState', { sessionId, viewId: 'datasets' }), {});
    await request('/sessions', 'close', { sessionId });
    await request('/sessions', 'close', { sessionId: first.sessionId });
    console.log('Same-named databases, cross-organization transfer and private view state passed');
}

async function exercise() {
    console.log('Starting temporary Compose project', project, browserName);
    await start();
    browser = await { chromium, firefox, webkit }[browserName].launch();
    const owner = await signup('owner');
    const member = await signup('member');
    const { context, org } = owner;
    const request = apps(owner, org.id);
    await request('/manage', 'install', { appId }, 403);
    admin = owner.user.id;
    await start();
    assert.equal((await request('', 'list')).capabilities.canManageApps, true);
    console.log('Platform admin ID enabled, organization ownership alone denied');
    if (retrieval) {
        compose('exec', '-d', 'dory', 'node', '/tmp/test-ai/retrieval-server.mjs');
        const response = await context.request.post('/api/organization/ai-providers', {
            headers: { origin },
            data: {
                provider: 'openai-compatible',
                model: '',
                baseUrl: 'http://127.0.0.1:8787/v1',
                retrievalModels: [
                    { purpose: 'embedding', protocol: 'openai', model: 'crc32-words-64', dimensions: 64, enabled: true, isDefault: true },
                    { purpose: 'embedding', protocol: 'openai', model: 'apple-sentence-en-v1', dimensions: 512, enabled: true, isDefault: false },
                    { purpose: 'rerank', protocol: 'jina', model: 'term-overlap', enabled: true, isDefault: true },
                ],
            },
        });
        assert.equal(response.status(), 200, 'Registering a self-hosted retrieval provider');
    }
    const page = await context.newPage();
    page.setDefaultTimeout(25000);
    await page.addLocatorHandler(page.getByTestId('release-album'), locator => locator.getByRole('button', { name: 'Close', exact: true }).click());
    page.on('pageerror', error => console.warn('Browser error', error.message.slice(0, 250)));
    page.on('console', msg => {
        if (msg.type() === 'error' && /Content Security Policy|CORS|dory-app/.test(msg.text())) console.warn(msg.text().slice(0, 250));
    });
    page.on('response', res => {
        const { pathname } = new URL(res.url());
        if (res.status() >= 400 && /^\/(api\/apps|dory-app)\b/.test(pathname)) console.warn(res.status(), pathname);
    });
    let acknowledged = false;
    page.on('request', req => {
        if (new URL(req.url()).pathname === '/api/apps/manage' && req.method() === 'POST') {
            const { action, success } = req.postDataJSON();
            if (action === 'probe' && success) acknowledged = true;
        }
    });
    await page.goto('/' + org.slug + '/apps?tab=development');
    const guide = page.getByTestId('app-developer-guide');
    await expect(guide).toBeVisible({ timeout: 30000 });
    await expect(guide.locator('button')).toHaveCount(3);
    await expect(guide.locator('a').first()).toHaveAttribute('href', 'https://getdory.dev/docs/apps');
    await expect(page.getByText('Local projects', { exact: true })).toHaveCount(0);
    await page.goto('/' + org.slug + '/apps');
    async function openPicker(target, organization) {
        await target.goto('/' + organization.slug + '/connections');
        await target.getByTestId('add-connection').click();
        const dialog = target.getByTestId('connection-dialog');
        await dialog.getByRole('searchbox').fill(entry.driverName);
        return dialog;
    }
    async function install(release, fromPicker = false) {
        acknowledged = false;
        const { id, version } = release;
        const card = page.getByTestId('app-' + id);
        if (fromPicker) {
            const viewer = await member.context.newPage();
            await viewer.addLocatorHandler(viewer.getByTestId('release-album'), locator => locator.getByRole('button', { name: 'Close', exact: true }).click());
            const readonly = (await openPicker(viewer, member.org)).getByTestId('app-' + id);
            await expect(readonly).toContainText('Requires platform admin installation');
            await expect(readonly.getByRole('button', { name: 'Install and use', exact: true })).toHaveCount(0);
            await viewer.close();

            const form = await openPicker(page, org);
            const installButton = card.getByRole('button', { name: 'Install and use', exact: true });
            if (release.backend) {
                await installButton.click();
                await page.getByRole('alertdialog').getByRole('button', { name: 'Cancel', exact: true }).click();
                await expect(installButton).toBeEnabled();
                assert.equal((await request('', 'list')).jobs?.length ?? 0, 0);
            }
            await installButton.click();
            await expect(form.getByTestId('database-picker')).toBeVisible();
        } else {
            await card.getByRole('button', { name: 'Install', exact: true }).click();
        }
        if (release.backend) await page.getByRole('alertdialog').getByRole('button', { name: 'Install', exact: true }).click();
        await expect
            .poll(
                async () => {
                    const snapshot = await request('', 'list');
                    if (snapshot.failures?.[id]) throw new Error(snapshot.failures[id]);
                    return snapshot.installed.find(item => item.manifest.id === id)?.manifest.version;
                },
                { timeout: 180000 },
            )
            .toBe(version);
        assert.ok(acknowledged, 'Expected a real browser SDK readiness probe');
        if (fromPicker) {
            const form = page.getByTestId('connection-dialog');
            await expect(form.getByTestId('change-database')).toContainText(entry.driverName, { timeout: 30000 });
            await expect(form.locator('#app-directory-label')).toBeDisabled();
            await expect(form.locator('#app-directory-hint')).toContainText('Ask a platform administrator');
            await expect(form.getByTestId('save-connection')).toBeDisabled();
            await form.getByRole('button', { name: 'Cancel', exact: true }).click();
            await page.goto('/' + org.slug + '/apps');
            console.log('Member catalog visibility, admin installation and unassigned database guidance passed');
        }
        console.log('Signed server installation and sandboxed probe passed', id);
        return card;
    }
    const card = await install(entry, !databend && !discover);
    if (databend) return databend.exercise({ page, owner, member, request, apps, auth, origin, appId });
    if (discover) await install(extension);

    const { directories } = await request('/directories', 'admin');
    const { handle } = directories.find(d => d.label === 'A');
    await expect(card).toHaveAttribute('data-installed', 'true', { timeout: 25000 });
    await expect(card.getByRole('img', { name: 'Installed', exact: true })).toHaveCount(0);
    await expect(card.getByText('Installed', { exact: true })).toHaveCount(0);
    await expect(card.getByRole('button', { name: 'New Connection' })).toHaveCount(0);
    await page.getByRole('tab', { name: 'Data directories' }).click();
    const row = page.getByRole('row').filter({ has: page.getByRole('cell', { name: 'A', exact: true }) });
    await row.getByRole('button', { name: 'Assign' }).click();
    const editor = page.getByRole('dialog', { name: 'Manage database' });
    await editor.getByLabel('Database', { exact: true }).fill('Test products');
    await editor.getByRole('combobox', { name: 'Organization' }).click();
    await page.getByRole('option', { name: org.name, exact: true }).click();
    await editor.getByRole('button', { name: 'Save assignment' }).click();
    await expect(editor).toBeHidden();
    await expect(page.getByRole('row').filter({ hasText: 'Test products' })).toContainText(org.name);
    await page.getByRole('tab', { name: 'All apps' }).click();
    await card.getByTestId('app-details-' + appId).click();
    await page.getByTestId('app-detail').getByRole('button', { name: 'New Connection', exact: true }).click();
    const form = page.getByTestId('connection-dialog');
    await expect(form.locator('#app-connection-directory')).toHaveCount(0);
    await form.locator('#app-directory-label').click();
    await page.getByRole('option', { name: 'Test products', exact: true }).click();
    await form.getByPlaceholder('Give your data source a friendly name').fill('Product gallery');
    await form.getByRole('button', { name: 'Metadata', exact: true }).click();
    await form.getByRole('combobox').click();
    await page.getByRole('option', { name: 'Staging', exact: true }).click();
    await form.getByRole('radio', { name: 'Blue', exact: true }).click();
    await form.getByRole('button', { name: 'General', exact: true }).click();
    await form.getByTestId('test-connection').click();
    await expect(form.getByText(/Data source test succeeded/)).toBeVisible({ timeout: 30000 });
    await form.getByTestId('save-connection').click();
    await page.waitForURL(/\/app_[^/]+\/apps\/(datasets|sql)/);
    const { id, environment: sourceEnvironment, tags } = (await request('', 'list')).connections.find(c => c.name === 'Product gallery');
    assert.ok(id.startsWith('app_'));
    assert.equal(sourceEnvironment, 'staging');
    assert.equal(tags, 'blue');
    console.log('Managed directory editor, database selector and shared connection form passed');
    if (retrieval) {
        await page.goto('/' + org.slug + '/' + id + '/apps/datasets');
        const frame = page.frameLocator('iframe[title="LanceDB Studio"]');
        const button = name => frame.getByRole('button', { name, exact: true });
        const prompt = page.getByRole('alertdialog');
        const search = async (table, text, model) => {
            await button(table).click();
            await button('Search').click();
            await frame.getByRole('searchbox', { name: 'Query text' }).fill(text);
            await expect(frame.getByRole('combobox', { name: 'Embedding model' })).toContainText(model, { timeout: 30000 });
        };
        const approve = async (model, text) => {
            await expect(prompt).toContainText(model, { timeout: 30000 });
            await expect(prompt).toContainText(text);
            await prompt.getByRole('button').last().click();
        };
        const run = button('Run search');
        const first = frame.getByRole('listitem').first();
        await search('words', 'Red triangle', 'crc32-words-64');
        await frame.getByRole('checkbox', { name: 'Reranker' }).check();
        await run.click();
        await approve('crc32-words-64', 'Red triangle');
        await approve('term-overlap', 'Red triangle');
        await expect(first).toContainText(/red triangle/i, { timeout: 30000 });
        await expect(button('Reranked')).toBeVisible();
        await run.click();
        await expect(run).toBeEnabled({ timeout: 30000 });
        await expect(prompt).toHaveCount(0);
        if (process.env.DORY_PLAYGROUND_SCREENSHOTS) await page.screenshot({ path: join(process.env.DORY_PLAYGROUND_SCREENSHOTS, 'web-results.png') });
        const revoke = await context.request.post('/api/apps/backend/manage', {
            headers: { origin, 'x-dory-organization-id': org.id, 'x-dory-user-id': owner.user.id },
            data: { appId, connectionId: id, input: { action: 'ai.revoke' } },
        });
        assert.equal(revoke.status(), 200);
        await run.click();
        await expect(prompt).toContainText('crc32-words-64', { timeout: 30000 });
        await prompt.getByRole('button').first().click();
        await search('sentences', 'Fresh bread from the oven', 'apple-sentence-en-v1');
        await run.click();
        await approve('apple-sentence-en-v1', 'Fresh bread from the oven');
        await expect(first).toContainText('Baking a loaf', { timeout: 30000 });
        if (process.env.DORY_PLAYGROUND_SCREENSHOTS) await page.screenshot({ path: join(process.env.DORY_PLAYGROUND_SCREENSHOTS, 'web-semantic.png') });
        console.log('Desktop-compatible embedding, reranking, revocation and precomputed semantic retrieval passed in Web');
        return;
    }
    if (discover) {
        const { sessionId } = await request('/sessions', 'open', { id });
        const observer = await signup('observer');
        await page.goto('/' + org.slug + '/apps');
        await discover.exercise({
            appId: extension.id,
            page,
            owner,
            member: observer,
            request,
            apps,
            auth,
            origin,
            card: page.getByTestId('app-' + extension.id),
            publishUpdate,
        });
        assert.ok((await request('/sessions', 'call', { sessionId, requestId: 'post-update', call: { method: 'listTables', params: {} } })).includes('products'));
        await request('/sessions', 'close', { sessionId });
        console.log('Studio remains usable during Discover installation, update and rollback');
    }
    const outside = apps(member, member.org.id);
    await outside('/sessions', 'open', { id }, 409);
    await checkOrganizations(request, outside, org, member.org, directories, id);
    const invitation = await auth(context, 'organization/invite-member', { organizationId: org.id, email: member.email, role: 'member' });
    await auth(member.context, 'organization/accept-invitation', { invitationId: invitation.id });
    await auth(member.context, 'organization/set-active', { organizationId: org.id });
    const shared = apps(member, org.id);
    // A stale tab from the owner's account may still have this organization ID.
    const staleTab = apps({ context: member.context, user: owner.user }, org.id);
    await staleTab('', 'list', {}, 403);
    await shared('/manage', 'disable', { appId }, 403);
    await shared('/directories', 'admin', {}, 403);
    await shared('/connections', 'testConnection', { appId, handle }, 403);
    assert.equal(
        (await shared('', 'list')).connections.some(c => c.id === id),
        false,
    );
    await shared('/sessions', 'open', { id }, 403);
    const access = await context.request.post('/api/organization/source-access?organizationId=' + encodeURIComponent(org.id), {
        headers: { origin },
        data: { action: 'policy', role: 'member', policy: { mode: 'rules', rules: [{ level: 'read', connectionIds: [id], tagIds: [], environments: [] }] } },
    });
    assert.equal(access.status(), 200);
    const listed = (await shared('', 'list')).connections.find(c => c.id === id);
    assert.ok(listed && listed.available && !listed.directory);
    console.log('Directory grants, connection creation and member permissions passed');

    await page.close();
    compose('stop', 'catalog');
    await start(); // Force-recreate only Dory. Preserve its volume and PostgreSQL.
    await request('/catalog', 'catalog', {}, 400);
    const recovered = await shared('', 'list');
    assert.equal(recovered.installed.find(a => a.manifest.id === appId && a.enabled)?.manifest.version, entry.version);
    if (extension) assert.equal(recovered.installed.find(a => a.manifest.id === extension.id && a.enabled)?.manifest.version, extension.version);
    assert.equal(recovered.connections.find(c => c.id === id)?.available, true);
    assert.equal((await request('/directories', 'list', { appId })).find(d => d.handle === handle)?.label, 'Test products');
    console.log('Restored the app, database grant and shared connection with the catalog offline');

    const reader = await member.context.newPage();
    reader.setDefaultTimeout(30000);
    await reader.addLocatorHandler(reader.getByTestId('release-album'), locator => locator.getByRole('button', { name: 'Close', exact: true }).click());
    await reader.goto('/' + org.slug + '/' + id + '/apps/datasets');
    const frame = reader.frameLocator('iframe[title="LanceDB Studio"]');
    const click = label => frame.getByRole('button', { name: label, exact: true }).click();
    await click('products');
    const rows = frame.locator('[data-studio-row]');
    await expect(rows).toHaveCount(50, { timeout: 15000 });
    await expect(rows.first()).toContainText('Product 001');
    await expect(rows.first().locator('img')).toHaveJSProperty('naturalWidth', 96);
    await click('Next page');
    await expect(rows.first()).toContainText('Product 051', { timeout: 30000 });
    await click('Gallery');
    await frame.getByText('Product 055', { exact: true }).click();
    await click('Find similar');
    await expect(frame.locator('ol li')).toHaveCount(10, { timeout: 15000 });
    async function switchView(name) {
        const link = reader.getByRole('link', { name, exact: true });
        await expect(link).toHaveAttribute('href', /[?&]table=products(&|$)/);
        await link.click();
    }
    await switchView('Versions');
    await expect(frame.getByRole('heading', { name: 'Versions' })).toBeVisible({ timeout: 15000 });
    await expect(frame.locator('tbody tr')).toHaveCount(2, { timeout: 30000 });
    await expect(frame.locator('header').getByTitle('products', { exact: true })).toHaveText('products');
    await switchView('Explorer');
    const explorer = reader.getByTestId('plugin-explorer');
    await expect(explorer.getByText('Product 001', { exact: true })).toBeVisible({ timeout: 15000 });
    await switchView('Datasets');
    async function restored() {
        await expect(frame.locator('header').getByTitle('products', { exact: true })).toHaveText('products', { timeout: 15000 });
        await expect(frame.getByRole('button').filter({ hasText: 'Product 051' })).toBeVisible({ timeout: 15000 });
        await expect(frame.getByRole('button', { pressed: true }).filter({ hasText: 'Product 055' })).toBeVisible({ timeout: 15000 });
        await expect(frame.getByRole('complementary', { name: 'Record details' })).toContainText('Product 055', { timeout: 15000 });
    }
    await restored();
    await reader.reload();
    await restored();
    console.log('Member gallery, pagination, similarity search, history, Explorer and view restoration passed');

    const { sessionId } = await shared('/sessions', 'open', { id });
    await request('/sessions', 'close', { sessionId }, 409);
    const grant = (await request('/directories', 'admin')).directories.find(d => d.handle === handle);
    await request('/directories', 'assign', { handle, appId, label: grant.label, version: grant.version, organizationId: null });
    await shared('/sessions', 'call', { sessionId, requestId: 'read', call: { method: 'listTables', params: {} } }, 409);
    console.log('Session ownership and live revocation passed');
}

try {
    await prepare();
    await exercise();
} catch (error) {
    if (created) {
        const diagnostics = compose('logs', '--no-color', '--tail', '80', 'dory', 'catalog');
        console.error(
            diagnostics
                .split('\n')
                .filter(line => /app-host|Error|failed|ENOENT|EACCES|FATAL/i.test(line))
                .slice(-12)
                .join('\n'),
        );
    }
    throw error;
} finally {
    try {
        await browser?.close();
    } finally {
        if (created) compose('down', '--volumes', '--timeout', '10');
        await rm(scratch, { recursive: true, force: true });
    }
}
