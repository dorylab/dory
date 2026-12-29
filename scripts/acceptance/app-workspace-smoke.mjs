import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { cp, mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { once } from 'node:events';
import { pathToFileURL } from 'node:url';
import { extractArchive, verifyManifest } from '@dory/app-host/manager/archive';
import { archive } from '../../packages/app-kit/src/archive.mjs';
import { candidate } from './discover-release.mjs';
import { developmentHost } from './development-host.mjs';
import { expect } from '@playwright/test';
import { _electron } from 'playwright';

// Release files and the directory chooser are fixtures. One reload faults only list()
// in the disposable profile. Session, authorization and driver calls always run as shipped.
const [dir, appPath, option] = process.argv.slice(2);
assert.ok(dir, 'Provide the independently built Studio checkout');
assert.ok(appPath, 'Provide the signed test build or --development for an isolated checkout');
const bundle = appPath === '--development' ? undefined : realpathSync(appPath);
function verifyBundle() {
    assert.ok(!bundle.includes('/Applications/'), 'Use a disposable signed app');
    execFileSync('codesign', ['--verify', '--deep', '--strict', bundle]);
    const signature = spawnSync('codesign', ['-d', '--verbose=4', bundle], { encoding: 'utf8' });
    assert.equal(signature.status, 0);
    assert.match(signature.stderr, /^Authority=Developer ID Application:/m);
    assert.match(signature.stderr, /flags=.*\(runtime\)/);
    return createHash('sha256')
        .update(readFileSync(path.join(bundle, 'Contents/MacOS/Dory')))
        .update(readFileSync(path.join(bundle, 'Contents/Resources/app.asar')))
        .digest('hex');
}
const fingerprint = bundle && verifyBundle();
function contents(root) {
    const hash = createHash('sha256');
    for (const filename of readdirSync(root, { recursive: true }).sort()) {
        const file = path.join(root, filename);
        if (statSync(file).isFile()) hash.update(filename).update(readFileSync(file));
    }
    return hash.digest('hex');
}
const studio = path.resolve(dir);
const release = await candidate(studio, 'dory.lancedb-studio', path.join(studio, 'dist/rc-v2/darwin-arm64'), 'arm64', 'darwin');
const latestVersion = release.entry.version;
const firstVersion = '0.99.7';
const secondVersion = '0.99.8';
const composedVersion = '0.99.9';
const id = 'com.dory.app.test.' + randomUUID();
const scheme = 'dory-test-' + randomUUID();
const out = path.resolve('.tmp', 'workspace-test');
await mkdir(out, { recursive: true });
const scratch = path.resolve('.tmp', id);
const keys = bundle ? undefined : generateKeyPairSync('ed25519');
const privateKey = keys?.privateKey ?? readFileSync('.tmp/p0-ed25519.pem', 'utf8');
const catalogUrl = 'https://github.com/dorylab/dory-apps/releases/latest/download/catalog-v3.json';
const directory = path.join(studio, 'fixtures', 'data');
const dataBefore = contents(directory);
let secondDirectory, secondBefore, web, development;
const releases = new Map([[latestVersion, release]]);

async function prepare() {
    await mkdir(scratch);
    const { createFixture } = await import(pathToFileURL(path.join(studio, 'fixtures/create.mjs')).href);
    secondDirectory = await createFixture(scratch, 'B', 1000);
    secondBefore = contents(secondDirectory);
    // Derive the upgrade sequence from one independently built candidate. Only
    // test versions and workspace layout differ. Native modules stay untouched.
    const unpacked = path.join(scratch, 'studio');
    await mkdir(unpacked);
    try {
        await extractArchive(release.file, unpacked, new AbortController().signal);
        const { manifest } = await verifyManifest(unpacked, release.entry);
        assert.equal(manifest.workspace.mode, 'composed');
        for (const [version, mode] of [
            [firstVersion, 'full'],
            [secondVersion, 'full'],
            [composedVersion, 'composed'],
        ]) {
            const file = path.join(scratch, 'studio-' + version + '.doryapp');
            await writeFile(path.join(unpacked, 'dory.manifest.json'), JSON.stringify({ ...manifest, version, workspace: { ...manifest.workspace, mode } }));
            releases.set(version, {
                ...release,
                file,
                entry: { ...release.entry, version, ...(await archive(unpacked, file)), url: new URL(path.basename(file), release.entry.url).href },
            });
        }
    } finally {
        await rm(unpacked, { recursive: true, force: true });
    }
    if (keys) {
        await cp('apps/electron/dist-electron', path.join(scratch, 'dist-electron'), { recursive: true });
        await cp('apps/electron/package.json', path.join(scratch, 'package.json'));
        await writeFile(
            path.join(scratch, 'dist-electron/main/apps/trust.json'),
            JSON.stringify({ url: catalogUrl, publicKey: keys.publicKey.export({ type: 'spki', format: 'pem' }) }),
        );
        development = await developmentHost(scratch, child => (web = child));
    }
}
let profile;
let app, page;
function signedIndex(url, revision, apps) {
    const raw = JSON.stringify({ schemaVersion: 2, revision, apps });
    return { [url]: raw, [url + '.sig']: sign(null, Buffer.from(raw), privateKey).toString('base64') };
}

async function feed(version, revision, { sampleGrid = false, exerciseRetry = false } = {}) {
    const { entry, file, screenshot } = releases.get(version);
    const listings = [entry];
    if (sampleGrid) {
        // These additional listings are only used to exercise the grid, never to install.
        for (let i = 1; i <= 15; i++) {
            listings.push({ ...entry, id: 'fixture.catalog-' + i, name: 'Fixture ' + i, arch: 'x64' });
        }
    }
    const responses = signedIndex(catalogUrl, revision, listings);
    const images = { [entry.screenshot]: screenshot };
    if (!sampleGrid) {
        const assets = path.join(studio, 'assets');
        const icon = readFileSync(path.join(assets, 'icon.png')).toString('base64');
        const screenshots = ['gallery', 'table', 'similar', 'versions'].map(view => {
            const name = 'studio-' + view + '.png';
            const url = new URL(name, entry.url).href;
            const preview = path.join(assets, name);
            images[url] = preview;
            return url;
        });
        const mediaUrl = new URL('catalog-media-v3.json', catalogUrl).href;
        Object.assign(responses, signedIndex(mediaUrl, revision, [{ id: entry.id, sha256: entry.sha256, icon, screenshots }]));
    }
    await app.evaluate(
        ({ app, protocol, dialog }, { responses, images, file, url, directory, exerciseRetry }) => {
            const fs = process.getBuiltinModule('node:fs');
            let failOnce = exerciseRetry;
            const galleryReady = exerciseRetry ? new Promise(resolve => app.once('test:resume-gallery', resolve)) : Promise.resolve();
            if (protocol.isProtocolHandled('https')) protocol.unhandle('https');
            protocol.handle('https', async request => {
                if (responses[request.url]) return new Response(responses[request.url]);
                if (images[request.url]) {
                    if (request.url.endsWith('/studio-table.png')) await galleryReady;
                    return new Response(fs.readFileSync(images[request.url]), { headers: { 'Content-Type': 'image/png' } });
                }
                if (request.url !== url) return new Response(null, { status: 404 });
                if (failOnce) {
                    failOnce = false;
                    return new Response(null, { status: 503 });
                }
                const bytes = fs.readFileSync(file);
                if (!exerciseRetry) return new Response(bytes);
                // Hold the transport, not the app manager, while exercising page changes.
                return new Response(
                    new ReadableStream({
                        start(controller) {
                            const split = Math.floor(bytes.length / 2);
                            app.once('test:resume-download', () => {
                                controller.enqueue(bytes.subarray(split));
                                controller.close();
                            });
                            controller.enqueue(bytes.subarray(0, split));
                        },
                    }),
                );
            });
            dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [directory] });
        },
        { responses, images, file, url: entry.url, directory, exerciseRetry },
    );
    return entry;
}
async function start() {
    app = await _electron.launch({
        ...(bundle ? { executablePath: path.join(bundle, 'Contents/MacOS/Dory') } : { args: [path.join(scratch, 'dist-electron/main.js')] }),
        env: {
            HOME: process.env.HOME,
            TMPDIR: process.env.TMPDIR,
            PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
            LANG: 'en_US.UTF-8',
            DORY_DISTRIBUTION: 'beta',
            DORY_ELECTRON_APP_ID: id,
            DORY_PROTOCOL_SCHEME: scheme,
            ...development,
        },
        timeout: 90000,
    });
    profile = await app.evaluate(({ app }) => app.getPath('userData'));
    assert.equal(path.basename(profile), id);
    if (bundle) {
        const status = await app.evaluate(({ app }) => ({ packaged: app.isPackaged, electron: process.versions.electron, version: app.getVersion() }));
        assert.equal(status.packaged, true);
        const pkg = JSON.parse(readFileSync('apps/electron/package.json', 'utf8'));
        assert.equal(status.electron, pkg.devDependencies.electron);
        assert.equal(status.version, pkg.version);
        console.log('Verified signed desktop', status);
    }
    app.on('console', msg => {
        if (msg.type() === 'error') console.log('Main error', msg.text().slice(0, 240));
    });
    page = await app.firstWindow({ timeout: 60000 });
    page.setDefaultTimeout(30000);
    page.on('pageerror', error => console.log('Page error', error.message.slice(0, 250)));
    page.on('console', msg => {
        if (msg.type() === 'error' && !msg.text().startsWith('Failed to load resource:')) console.log('page:', msg.text().slice(0, 215));
    });
    await page.waitForURL(url => url.hostname === '127.0.0.1', { timeout: 90000 });
    await page.addLocatorHandler(page.getByTestId('release-album'), () => page.keyboard.press('Escape'));
}
async function stop() {
    if (!app) return;
    await app.evaluate(({ app }, scheme) => app.removeAsDefaultProtocolClient(scheme), scheme).catch(() => {});
    await app.close();
    app = null;
}
async function body() {
    return await page
        .locator('body')
        .innerText({ timeout: 3000 })
        .catch(() => 'no document');
}
// The production build scopes CSS Modules. Use accessible/structural markers.
const galleryGrid = 'main div:has(> button[aria-pressed] > div)';
const studioFrame = () => page.frameLocator('iframe[title="LanceDB Studio"]');
const sourceButton = title => page.locator(`button[data-sidebar="menu-button"][title="${title}"]`);
const sidebarLink = name => page.getByRole('link', { name, exact: true }).and(page.locator('a[data-sidebar="menu-button"]'));
const fullMenu = ['Datasets', 'Versions', 'Explorer'];
const composedMenu = ['Explorer', 'Datasets', 'Versions'];
const connectionForm = () => page.getByTestId('connection-dialog');
const connectionName = () => connectionForm().getByPlaceholder('Give your data source a friendly name');
const driverType = () => connectionForm().getByLabel('Type');
async function expectInstalled(card, timeout = 5000) {
    await expect(card).toHaveAttribute('data-installed', 'true', { timeout });
    await expect(card.getByRole('img', { name: 'Installed', exact: true })).toHaveCount(0);
}
async function checkStudioLogo(container) {
    const icon = container.locator('img[alt="LanceDB"]');
    await expect(icon).toBeVisible();
    await expect(icon).toHaveAttribute('src', /^data:image\/png;base64,/);
    await icon.evaluate(image => image.decode());
}
async function checkStudioForm(original) {
    const form = connectionForm();
    await expect(form.getByRole('heading', { name: 'Create Data Source' })).toBeVisible();
    await expect(driverType()).toContainText('LanceDB');
    await expect(page.locator('[role="dialog"][data-state="open"]')).toHaveCount(1);
    if (original) assert.ok(await form.evaluate((node, initial) => node === initial, original), 'The original data source dialog must stay mounted');
    await expect(form.getByRole('navigation').getByRole('button')).toHaveText(['General', 'Metadata']);
    await expect(form.locator('#app-connection-directory')).toBeEnabled();
    await expect(form.getByText(/^(Authentication|Connection URL|Database File)$/)).toHaveCount(0);
    const footer = form.locator('[data-slot="dialog-footer"]');
    await expect(footer.getByRole('button')).toHaveText(['Test', 'Cancel', 'Create']);
}
async function selectMetadata(form) {
    await form.getByRole('button', { name: 'Metadata', exact: true }).click();
    await form.getByRole('combobox').click();
    await page.getByRole('option', { name: 'Staging', exact: true }).click();
    await form.getByRole('radio', { name: 'Blue' }).click();
    await form.getByRole('button', { name: 'General', exact: true }).click();
}
async function closeForm() {
    await connectionForm().locator('[data-slot="dialog-footer"]').getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(connectionForm()).toBeHidden();
}
async function showPicker() {
    await connectionForm().getByTestId('change-database').click();
    await expect(connectionForm().getByTestId('database-picker')).toBeVisible();
}
async function checkDriverSelection(connection, appId) {
    await checkStudioLogo(page.getByTestId('app-' + appId));
    await sidebarLink('Data Sources').click();
    const source = page.locator(`[data-connection-id="${connection.id}"]`);
    await checkStudioLogo(source);
    await expect(source.getByText('Staging', { exact: true })).toBeVisible();
    await expect(source.getByRole('img', { name: 'Blue' })).toBeVisible();
    await page.getByRole('button', { name: 'Filter', exact: true }).click();
    await page.getByRole('menuitemcheckbox', { name: 'Staging', exact: true }).click();
    await page.getByRole('menuitemcheckbox', { name: 'Blue', exact: true }).click();
    await expect(source).toBeVisible();
    await page.getByRole('menuitemcheckbox', { name: 'Blue', exact: true }).click();
    await page.getByRole('menuitemcheckbox', { name: 'Red', exact: true }).click();
    await expect(source).toHaveCount(0);
    await page.getByRole('button', { name: 'Clear filters', exact: true }).click();
    await page.keyboard.press('Escape');
    await expect(source).toBeVisible();
    await page.screenshot({ path: path.join(out, 'source-card.png') });
    const form = connectionForm();
    await source.getByRole('button', { name: 'More actions' }).click();
    await page.getByRole('menuitem', { name: 'Choose a new directory' }).click();
    await expect(form.getByRole('heading', { name: 'Edit Data Source' })).toBeVisible();
    await expect(connectionName()).toHaveValue(connection.name);
    await expect(driverType()).toBeDisabled();
    await form.getByRole('button', { name: 'Metadata', exact: true }).click();
    await expect(form.getByRole('combobox')).toContainText('Staging');
    await expect(form.getByRole('radio', { name: 'Blue' })).toHaveAttribute('aria-checked', 'true');
    await form.getByRole('button', { name: 'General', exact: true }).click();
    await checkStudioLogo(driverType());
    await expect(form.getByTestId('save-connection')).toHaveText('Save changes');
    await closeForm();
    await page.getByTestId('add-connection').click();
    const original = await form.evaluateHandle(node => node);
    const options = form.getByTestId('database-picker');
    const chooseSQLite = async () => {
        await options.getByRole('button', { name: 'SQLite', exact: true }).click();
        await expect(form.getByText('Existing database file', { exact: true })).toBeVisible();
        await expect(form.locator('#app-connection-directory')).toHaveCount(0);
    };
    await chooseSQLite();
    await connectionName().fill('Sample catalog');
    await showPicker();
    const studioOption = options.getByRole('button', { name: 'LanceDB', exact: true });
    await checkStudioLogo(studioOption);
    await expect(options.getByTestId('app-' + appId)).toHaveCount(0);
    const labels = await options.getByRole('button').allTextContents();
    assert.deepEqual(
        labels.filter(name => ['DuckDB', 'LanceDB', 'SQLite'].includes(name)),
        ['DuckDB', 'LanceDB', 'SQLite'],
    );
    await page.screenshot({ path: path.join(out, 'source-types.png'), animations: 'disabled' });
    await studioOption.click();
    await checkStudioForm(original);
    await checkStudioLogo(driverType());
    await expect(connectionName()).toHaveValue('Sample catalog');
    await expect(form.getByTestId('test-connection')).toBeDisabled();
    await expect(form.getByTestId('save-connection')).toBeDisabled();
    await form.locator('#app-connection-directory').click();
    await expect(form.getByTestId('save-connection')).toBeEnabled();
    await expect(form.getByLabel('Database directory')).toHaveValue(path.basename(directory));
    await page.screenshot({ path: path.join(out, 'source-form.png') });
    await showPicker();
    await chooseSQLite();
    await showPicker();
    await studioOption.click();
    await checkStudioForm(original);
    await expect(form.getByLabel('Database directory')).toHaveValue('');
    await expect(form.getByTestId('test-connection')).toBeDisabled();
    await expect(form.getByTestId('save-connection')).toBeDisabled();
    await showPicker();
    await form.getByRole('button', { name: 'Back' }).click();
    await checkStudioForm(original);
    await showPicker();
    await expect(studioOption).toHaveAttribute('aria-pressed', 'true');
    await form.getByTestId('app-details-' + appId).click();
    await form.getByTestId('app-detail').getByRole('button', { name: 'New Connection', exact: true }).click();
    await checkStudioForm(original);
    await expect(connectionName()).toHaveValue('Sample catalog');
    await original.dispose();
    await closeForm();
    console.log('Native form, in-place driver switching, App Center picker, data source logo and cancellation passed');
}
async function reinstallFromForm(appId) {
    await sidebarLink('Data Sources').click();
    await page.getByTestId('add-connection').click();
    const form = connectionForm();
    const original = await form.evaluateHandle(node => node);
    await form.getByRole('button', { name: 'SQLite', exact: true }).click();
    await connectionName().fill('Install from picker');
    await showPicker();
    await expect(form.getByRole('button', { name: 'LanceDB', exact: true })).toHaveCount(0);
    await expect(form.getByText(/native code/i)).toHaveCount(0);
    await form.getByRole('tab', { name: 'Installable', exact: true }).click();
    await form.getByRole('searchbox').fill('LanceDB Studio');
    const originalUrl = page.url();
    await form.getByTestId('app-details-' + appId).click();
    const detail = form.getByTestId('app-detail');
    await checkStudioLogo(detail);
    await expect(detail.getByTestId('app-screenshot-3')).toHaveCount(1);
    await expect(page).toHaveURL(originalUrl);
    await form.getByTestId('app-back').click();
    await expect(form.getByRole('searchbox')).toHaveValue('LanceDB Studio');
    await page.screenshot({ path: path.join(out, 'source-install.png'), animations: 'disabled' });
    await form
        .getByTestId('app-' + appId)
        .getByRole('button', { name: 'Install', exact: true })
        .click();
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    await expect(form.getByTestId('app-' + appId)).toHaveCount(0, { timeout: 50000 });
    await expect(form.getByRole('searchbox')).toHaveValue('LanceDB Studio');
    await form.getByRole('tab', { name: 'All', exact: true }).click();
    await form.getByTestId('database-app:' + appId).click();
    await form.locator('#app-connection-directory').waitFor({ timeout: 50000 });
    await checkStudioForm(original);
    await checkStudioLogo(driverType());
    await expect(connectionName()).toHaveValue('Install from picker');
    await original.dispose();
    await closeForm();
}

async function acceptBackendInstall() {
    await page.getByRole('alertdialog').getByRole('button', { name: 'Install', exact: true }).click();
}
async function installFromStore({ id, version }) {
    const grid = page.getByTestId('app-grid');
    const card = grid.getByTestId('app-' + id);
    const detail = page.getByTestId('app-detail');
    const preview = page.getByTestId('app-preview');
    const previousImage = preview.getByRole('button', { name: 'Previous screenshot' });
    const nextImage = preview.getByRole('button', { name: 'Next screenshot' });
    const shots = detail.getByTestId('app-screenshots');
    const progress = page.getByTestId('app-progress-' + id);
    const open = async () => {
        await card.getByTestId('app-details-' + id).click();
        await page.waitForURL(url => url.searchParams.get('app') === id);
        await detail.waitFor();
    };
    const back = async () => {
        await page.getByTestId('app-back').click();
        await page.waitForURL(url => !url.searchParams.has('app'));
        await card.waitFor();
    };
    await expect(grid.getByTestId(/^app-details-/)).toHaveCount(16);
    await expect.poll(() => grid.evaluate(node => new Set(Array.from(node.children, card => Math.round(card.getBoundingClientRect().left))).size)).toBeGreaterThanOrEqual(3);
    await page.screenshot({ path: path.join(out, 'catalog-grid.png'), animations: 'disabled' });
    const last = grid.getByTestId('app-details-fixture.catalog-15');
    await expect(last).not.toBeInViewport();
    await last.scrollIntoViewIfNeeded();
    await expect(last).toBeInViewport();
    await last.click();
    await page.waitForURL(url => url.searchParams.get('app') === 'fixture.catalog-15');
    await detail.waitFor();
    await back();
    await expect(last).toBeInViewport();
    await open();
    await expect(shots.getByTestId(/^app-screenshot-/)).toHaveCount(1);
    await shots
        .getByTestId('app-screenshot-0')
        .locator('img')
        .evaluate(image => image.decode());
    await shots.getByTestId('app-screenshot-0').click();
    await expect(preview).toBeVisible();
    await expect(previousImage).toHaveCount(0);
    await expect(nextImage).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(preview).toBeHidden();
    await back();

    await feed(version, 2, { exerciseRetry: true });
    // Reloading alone keeps the verified first catalog until its TTL expires.
    await page.getByRole('button', { name: 'Refresh', exact: true }).click();
    await checkStudioLogo(card);
    await expect(card).not.toContainText('Data Source App');
    await expect(grid.getByTestId(/^app-details-/)).toHaveCount(1);
    await expect(grid.locator('img[src^="https://"]')).toHaveCount(0);
    assert.ok(await card.evaluate(node => node.clientWidth < node.parentElement.clientWidth / 2), 'A lone app should not expand to fill the grid');
    await page.screenshot({ path: path.join(out, 'catalog.png'), animations: 'disabled' });
    await open();
    await checkStudioLogo(detail);
    const permissions = detail.getByRole('button', { name: 'Permissions and capabilities', exact: true });
    await expect(permissions).toHaveAttribute('aria-expanded', 'false');
    await permissions.click();
    await expect(detail.getByText('Driver capabilities', { exact: true })).toBeVisible();
    await permissions.click();
    await expect(permissions).toHaveAttribute('aria-expanded', 'false');
    await expect(detail.getByRole('button', { name: 'Install', exact: true })).toHaveText('Install');
    await expect(shots.getByTestId(/^app-screenshot-/)).toHaveCount(4);
    const first = shots.getByTestId('app-screenshot-0');
    const delayed = shots.getByTestId('app-screenshot-1');
    await expect(first).toBeEnabled();
    await expect(delayed).toBeDisabled();
    await expect(delayed).toHaveAttribute('aria-busy', 'true');
    const reserved = await delayed.boundingBox();
    assert.ok(reserved.width > 0 && reserved.height > 0);
    await app.evaluate(({ app }) => app.emit('test:resume-gallery'));
    await expect(shots.locator('[data-testid^="app-screenshot-"]:enabled')).toHaveCount(4);
    assert.deepEqual(await delayed.boundingBox(), reserved, 'Loading a screenshot must not move or resize its slot');
    const sizes = await shots.locator('img').evaluateAll(images => images.map(image => [image.clientWidth, image.clientHeight, getComputedStyle(image).objectFit]));
    assert.equal(sizes.length, 4);
    assert.ok(sizes.every(([width, height, fit]) => width > 0 && height > 0 && height <= 420 && Math.abs(height - sizes[0][1]) <= 1 && fit === 'contain'));
    await page.screenshot({ path: path.join(out, 'catalog-detail.png'), animations: 'disabled' });
    const previous = shots.getByRole('button', { name: 'Previous screenshot' });
    const next = shots.getByRole('button', { name: 'Next screenshot' });
    await expect(previous).toBeDisabled();
    await next.click();
    await expect(previous).toBeEnabled();
    await previous.click();
    await expect(previous).toBeDisabled();
    await shots.locator('[data-slot="carousel-content"]').hover();
    await page.mouse.wheel(110, 0);
    await expect(previous).toBeEnabled();
    await page.mouse.wheel(-110, 0);
    await expect(previous).toBeDisabled();
    await first.click();
    await expect(preview).toHaveAttribute('data-index', '0');
    await expect(previousImage).toBeDisabled();
    await nextImage.hover();
    const [left, image, right] = await Promise.all([previousImage, preview.locator('img'), nextImage].map(locator => locator.boundingBox()));
    assert.ok(left.x + left.width <= image.x && right.x >= image.x + image.width, 'Preview controls should flank the image');
    for (const button of [left, right]) {
        assert.ok(Math.abs(button.y + button.height / 2 - (image.y + image.height / 2)) < 2, 'Preview controls should be vertically centered');
    }
    await nextImage.click();
    await expect(preview).toHaveAttribute('data-index', '1');
    await preview.locator('img').evaluate(element => element.decode());
    const nextBounds = await preview.locator('img').boundingBox();
    assert.ok(Math.abs(nextBounds.height - image.height) < 1 && Math.abs(nextBounds.width - image.width) < 1, 'Preview size stays fixed across screenshots');
    await previousImage.click();
    await expect(preview).toHaveAttribute('data-index', '0');
    await page.keyboard.press('ArrowRight');
    await expect(preview).toHaveAttribute('data-index', '1');
    await preview.locator('img').evaluate(image => image.decode());
    await expect(preview).toContainText('2 / 4');
    await page.keyboard.press('ArrowLeft');
    await expect(preview).toHaveAttribute('data-index', '0');
    await page.keyboard.press('Escape');
    await expect(preview).toBeHidden();
    await expect(first).toBeFocused();
    await back();

    const install = card.getByRole('button', { name: 'Install', exact: true });
    const hint = page.getByRole('tooltip', { name: 'Install', exact: true });
    await expect(install).toHaveText('');
    await expect(install.locator('svg')).toBeVisible();
    await card.getByTestId('app-details-' + id).press('Tab');
    await expect(install).toBeFocused();
    await expect(hint).toBeVisible();
    await page.keyboard.press('Shift+Tab');
    await expect(hint).toBeHidden();
    await install.hover();
    await expect(hint).toBeVisible();
    await page.screenshot({ path: path.join(out, 'catalog-install-hover.png'), animations: 'disabled' });
    await install.click();
    await acceptBackendInstall();
    await expect(card.getByRole('alert')).toBeVisible({ timeout: 30000 });
    await expect(detail).toBeHidden();
    const retry = card.getByRole('button', { name: 'Retry', exact: true });
    await expect(retry).toHaveText('Retry');
    await retry.press('Enter');
    await acceptBackendInstall();
    await expect(progress).toHaveAttribute('data-phase', 'downloading', { timeout: 30000 });
    await expect.poll(() => page.evaluate(async () => (await window.doryApps.list()).jobs?.[0]?.received), { timeout: 30000 }).toBeGreaterThan(0);
    await open();
    await expect(progress).toHaveAttribute('data-phase', 'downloading');
    await page.reload();
    await expect(detail.getByTestId('app-progress-' + id)).toHaveAttribute('data-phase', 'downloading', { timeout: 30000 });
    await expect(detail.getByRole('button', { name: 'Install', exact: true })).toHaveCount(0);
    await back();
    await expect(card.getByTestId('app-progress-' + id)).toHaveAttribute('data-phase', 'downloading');
    const jobs = await page.evaluate(async () => (await window.doryApps.list()).jobs);
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0].appId, id);
    assert.ok(jobs[0].received > 0 && jobs[0].received < jobs[0].total);
    assert.ok(await app.evaluate(({ app }) => app.emit('test:resume-download')));
    const installing = progress.and(page.locator('[data-phase="installing"]'));
    await installing.waitFor();
    await expect(installing).toContainText(/installing/i);
    await expect(installing).not.toContainText('100%');
    await page.screenshot({ path: path.join(out, 'catalog-installing.png'), animations: 'disabled' });
    await expectInstalled(card, 50000);
    await expect(card.getByText('Installed', { exact: true })).toHaveCount(0);
    await expect(card.getByRole('button', { name: 'New Connection' })).toHaveCount(0);
    await expect(progress).toHaveCount(0);
    const installed = page.getByRole('tab', { name: 'Installed', exact: true });
    await installed.click();
    await page.waitForURL(url => url.searchParams.get('tab') === 'installed');
    await open();
    await back();
    await expect(installed).toHaveAttribute('aria-selected', 'true');
    assert.equal(new URL(page.url()).searchParams.get('tab'), 'installed');
    await expectInstalled(card);
    await open();
    await detail.getByRole('button', { name: 'New Connection', exact: true }).click();
    console.log('App Center grid, single screenshot, signed media, preview navigation, installation across reload and tab restoration passed');
}

async function checkSecondarySidebar(active = false) {
    const group = page.locator('ul[data-sidebar="menu"]').filter({ has: sidebarLink('Settings') });
    await expect(group.locator('[data-sidebar="menu-button"]')).toHaveText(['App Center', 'Settings', 'Help']);
    await expect(page.getByRole('button', { name: 'Toggle theme', exact: true })).toHaveCount(0);
    const center = sidebarLink('App Center');
    await expect(center).toHaveCount(1);
    await expect(center).toBeVisible();
    await expect(center).toHaveAttribute('data-active', String(active));
    if (active) await expect(center).toHaveAttribute('aria-current', 'page');
    else await expect(center).not.toHaveAttribute('aria-current', 'page');
}
async function openAppCenter(root) {
    await sidebarLink('App Center').click();
    await page.waitForURL(url => url.pathname === root.pathname + 'apps');
    await checkSecondarySidebar(true);
}
let mode = 'full';
async function checkSidebar(active) {
    await sourceButton('商品图库').getByRole('img', { name: 'Connected' }).waitFor();
    await checkSecondarySidebar();
    assert.equal(await page.getByRole('link', { name: /^(Data Sources|SQL Console)$/ }).count(), 0);
    if (mode === 'full') {
        for (const name of fullMenu) await expect(sidebarLink(name)).toHaveCount(0);
        if (active === 'Explorer') {
            await expect(page.getByTestId('plugin-explorer').getByRole('link', { name: 'Back to LanceDB Studio' })).toBeVisible();
        } else {
            const nav = studioFrame().getByRole('navigation');
            await expect(nav.getByRole('button')).toHaveText(fullMenu);
            await expect(nav.locator('button[aria-current=page]')).toHaveText(active);
        }
        return;
    }
    const group = page.locator('ul[data-sidebar="menu"]').filter({ has: sidebarLink('Datasets') });
    await expect(group.locator('[data-sidebar="menu-button"]')).toHaveText(composedMenu);
    await expect(group.locator('[data-active=true]')).toHaveText(active);
    if (active === 'Explorer') {
        const explorer = page.getByTestId('plugin-explorer');
        await expect(explorer.getByRole('link', { name: 'Back to LanceDB Studio' })).toHaveCount(0);
        await expect(explorer.getByRole('link', { name: '商品图库', exact: true })).toHaveAttribute('href', /\/explorer$/);
    } else await expect(studioFrame().getByRole('navigation')).toHaveCount(0);
    for (const name of composedMenu) assert.equal(await page.getByRole('link', { name, exact: true }).count(), 1);
}
async function openView(name, table = 'products') {
    if (mode === 'full') {
        if (new URL(page.url()).pathname.endsWith('/explorer')) {
            assert.equal(name, 'Datasets');
            await page.getByTestId('plugin-explorer').getByRole('link', { name: 'Back to LanceDB Studio' }).click();
        } else {
            await studioFrame().getByRole('navigation').getByRole('button', { name, exact: true }).click();
        }
        const suffix = name === 'Explorer' ? '/explorer' : '/apps/' + name.toLowerCase();
        await page.waitForURL(url => url.pathname.endsWith(suffix) && url.searchParams.get('table') === table);
        await checkSidebar(name);
        return;
    }
    const link = sidebarLink(name);
    await expect.poll(async () => new URL(await link.getAttribute('href'), page.url()).searchParams.get('table')).toBe(table);
    const target = new URL(await link.getAttribute('href'), page.url());
    await link.click();
    await page.waitForURL(url => url.pathname === target.pathname && url.searchParams.get('table') === table);
    await checkSidebar(name);
}
async function checkVersions() {
    await openView('Versions');
    const frame = studioFrame();
    await frame.getByRole('heading', { name: 'Versions' }).waitFor();
    await frame.locator('aside button[title="products"][aria-pressed=true]').waitFor();
    await frame.locator('tbody tr').nth(1).waitFor();
    assert.equal(await frame.locator('tbody tr').count(), 2);
}
async function checkGallery(scroll) {
    const frame = studioFrame();
    await frame.locator('[data-studio-ready=true]').waitFor({ timeout: 55000 });
    await checkSidebar('Datasets');
    await frame.locator(galleryGrid).getByText('Product 051', { exact: true }).waitFor();
    await frame
        .locator(galleryGrid + ' > button[aria-pressed=true]')
        .getByText('Product 085', { exact: true })
        .waitFor();
    await frame.locator('main aside').getByText('Product 085', { exact: true }).first().waitFor();
    await expect(frame.locator(galleryGrid).locator('..')).toHaveJSProperty('scrollTop', scroll);
    assert.equal(await frame.getByRole('button', { name: 'Open in Explorer' }).count(), 0);
}
// Compare the effective host palette with the isolated document and its rendered controls.
function palette(node) {
    const style = getComputedStyle(node);
    const names = ['--primary', '--primary-foreground', '--background', '--foreground', '--sidebar', '--border', '--muted-foreground', '--radius', '--app-font-size'];
    return Object.fromEntries(names.map(name => [name, style.getPropertyValue(name).trim()]));
}
async function checkTheme(gallery = false) {
    const frame = studioFrame();
    const host = await page.locator('body').evaluate(palette);
    await expect.poll(() => frame.locator('body').evaluate(palette)).toEqual(host);
    if (gallery) {
        await page.mouse.move(1, 1);
        const button = frame.getByRole('button', { name: 'Find similar', exact: true });
        const { backgroundColor, color } = await button.evaluate(node => {
            const { backgroundColor, color } = getComputedStyle(node);
            return { backgroundColor, color };
        });
        await expect(sidebarLink('Datasets')).toHaveCSS('background-color', backgroundColor);
        await expect(sidebarLink('Datasets')).toHaveCSS('color', color);
        await expect(frame.locator(galleryGrid + ' > button[aria-pressed=true]')).toHaveCSS('border-top-color', backgroundColor);
    }
    return frame.locator('aside button[aria-pressed=true]').evaluate(node => getComputedStyle(node).backgroundColor);
}
async function checkLiveThemes(scroll) {
    const frame = studioFrame();
    const started = () => frame.locator('html').evaluate(() => performance.timeOrigin);
    const initial = await started();
    // Settings is a separate route. Simulate a mode change from another window without unmounting Studio.
    const changeMode = async mode => {
        await page.evaluate(newValue => window.dispatchEvent(new StorageEvent('storage', { key: 'theme', newValue })), mode);
        await expect(frame.locator('html')).toHaveAttribute('data-theme', mode);
    };
    const accent = async (from, to) => {
        assert.ok(await page.locator('body').evaluate((node, [from, to]) => node.classList.replace('theme-' + from, 'theme-' + to), [from, to]));
        return checkTheme(true);
    };
    await expect(page.locator('body')).toHaveClass(/\btheme-green\b/);
    const green = await checkTheme(true);
    assert.notEqual(await accent('green', 'blue'), green);
    assert.equal(await accent('blue', 'green'), green);
    await changeMode('dark');
    const dark = await checkTheme(true);
    assert.notEqual(dark, green);
    await page.screenshot({ path: path.join(out, 'theme-green-dark.png') });
    assert.notEqual(await accent('green', 'amber'), dark);
    assert.equal(await accent('amber', 'green'), dark);
    await changeMode('light');
    assert.equal(await checkTheme(true), green);
    assert.equal(await started(), initial, 'Changing the host theme must not reload Studio');
    await checkGallery(scroll);
    console.log('Host theme inheritance, live accent and light/dark changes without reloading Studio passed');
}
async function checkWithoutConnectionList(scroll) {
    // Reproduce the startup race with no cached list and no successful retry.
    const file = path.join(profile, 'unavailable-list.cjs');
    await writeFile(
        file,
        `if (process.isMainFrame) {
            const { ipcRenderer } = require('electron');
            const invoke = ipcRenderer.invoke.bind(ipcRenderer);
            ipcRenderer.invoke = (channel, ...args) => channel === 'apps:request' && args[0] === 'list'
                ? Promise.resolve({ error: 'SESSION_CLOSED' })
                : invoke(channel, ...args);
        }`,
        { flag: 'wx', mode: 0o600 },
    );
    const registration = await app.evaluate(({ session }, filePath) => session.defaultSession.registerPreloadScript({ type: 'frame', filePath }), file);
    try {
        await page.reload();
        await assert.rejects(
            page.evaluate(() => window.doryApps.list()),
            /SESSION_CLOSED/,
        );
        await checkGallery(scroll);
        await checkVersions();
        await openView('Datasets');
        await checkGallery(scroll);
    } finally {
        await app.evaluate(({ session }, id) => session.defaultSession.unregisterPreloadScript(id), registration);
        await rm(file);
    }
    await page.reload();
    await checkGallery(scroll);
}
async function run() {
    await start();

    await page.getByTestId('start-local-workspace').or(page.getByTestId('guest-sign-in')).first().click({ timeout: 60000 });
    await page.waitForURL(/\/[^/]+\/(?:connections|work)$/, { timeout: 60000 });
    const entry = await feed(firstVersion, 1, { sampleGrid: true });
    const root = new URL('/' + new URL(page.url()).pathname.split('/')[1] + '/', page.url());
    if (!new URL(page.url()).pathname.endsWith('/connections')) await sidebarLink('Data Sources').click();
    await page.getByTestId('add-connection').waitFor();
    await checkSecondarySidebar();
    await page.screenshot({ path: path.join(out, 'app-center-nav.png'), animations: 'disabled' });
    const sidebar = page.locator('[data-slot="sidebar"][data-state]');
    const collapse = sidebar.getByRole('button', { name: 'Toggle Sidebar', exact: true });
    await collapse.click();
    await expect(sidebar).toHaveAttribute('data-state', 'collapsed');
    const mark = sidebarLink('App Center').locator('svg');
    await expect(mark).toBeInViewport({ ratio: 1 });
    const tileColors = await mark.locator('rect').evaluateAll(tiles => tiles.map(tile => getComputedStyle(tile).fill));
    assert.ok(new Set(tileColors).size > 1, 'App Center should retain its multicolor icon when collapsed');
    await openAppCenter(root);
    await collapse.click();
    await expect(sidebar).toHaveAttribute('data-state', 'expanded');
    await checkSecondarySidebar(true);
    if (bundle) assert.equal(await page.evaluate(async () => (await fetch('/api/desktop/app-context')).status), 404);
    const permissions = await page.evaluate(async () => {
        const access = await fetch('/api/organization/access').then(response => response.json());
        return access.data.access.permissions;
    });
    assert.ok(permissions.connection.create && permissions.connection.update && permissions.data.read, 'The fixture user must be allowed to create, edit and read data sources');
    const list = await page.evaluate(() => window.doryApps.list());
    console.log('initial snapshot', list.platform, list.installed.length);
    await installFromStore(entry);
    const form = connectionForm();
    await checkStudioForm();
    await connectionName().fill('商品图库');
    await form.locator('#app-connection-directory').click();
    await selectMetadata(form);
    await form.getByTestId('test-connection').click();
    await expect(form.getByRole('status')).toContainText('Data source test succeeded', { timeout: 30000 });
    await form.getByTestId('save-connection').click();
    await page.waitForURL(url => url.pathname.endsWith('/apps/datasets'));
    const listApps = () => page.evaluate(() => window.doryApps.list());
    const {
        connections: [connection],
        installed: [installedStudio],
    } = await listApps();
    assert.equal(installedStudio.manifest.workspace.mode, 'full');
    console.log('created connection', connection.id);
    const target = new URL(connection.id + '/apps/datasets', root).href;
    const frame = studioFrame();
    await frame.locator('[data-studio-ready=true]').waitFor({ timeout: 55000 });
    await checkSidebar('Datasets');
    await frame.getByText('Tables', { exact: true }).waitFor();
    await frame.getByText('Read only', { exact: true }).waitFor();
    const filter = frame.getByRole('textbox', { name: 'Filter tables' });
    await filter.fill('prod');
    await expect(frame.locator('aside button[title]')).toHaveText(['products']);
    await frame.locator('aside button[title="products"]').click();
    await filter.clear();
    await frame.getByText('Product 001', { exact: true }).first().waitFor();
    console.log('Products loaded');
    await page.screenshot({ path: path.join(out, 'products.png') });
    const click = async name => frame.getByRole('button', { name, exact: true }).click();
    const rows = frame.locator('[data-studio-row]');
    const names = [];
    for (const first of [1, 51, 101]) {
        if (first !== 1) await click('Next page');
        await frame
            .getByText('Product ' + String(first).padStart(3, '0'), { exact: true })
            .first()
            .waitFor();
        names.push(...(await rows.locator('td:nth-child(3)').allTextContents()));
    }
    assert.deepEqual(
        names,
        Array.from({ length: 123 }, (_, i) => 'Product ' + String(i + 1).padStart(3, '0')),
    );
    await click('Previous page');
    await frame.getByText('Product 051', { exact: true }).first().waitFor();
    await click('Previous page');
    await frame.getByText('Product 001', { exact: true }).first().waitFor();
    await click('Gallery');
    await frame.getByText('Product 001', { exact: true }).click();
    await click('Find similar');
    await frame.locator('ol li code').nth(9).waitFor();
    assert.deepEqual(
        await frame.locator('ol li code').allTextContents(),
        Array.from({ length: 10 }, (_, i) => String((i + 1) ** 2)),
    );
    const thumbnails = frame.locator(galleryGrid + ' > button');
    await thumbnails
        .first()
        .locator('img')
        .evaluate(img => img.decode());
    await thumbnails.nth(1).locator('span[role="img"]').waitFor();
    await thumbnails.nth(2).locator('span[role="img"]').waitFor();
    await frame
        .locator('main aside img')
        .first()
        .evaluate(img => img.decode());
    await page.screenshot({ path: path.join(out, 'gallery.png') });
    const isolated = await frame.locator('html').evaluate(() => !window.electron && !window.doryApps && !window.require && !window.process);
    assert.equal(isolated, true);
    console.log('Three pages, 123 products, top 10 and iframe isolation passed');
    await click('Close');
    await click('Next page');
    await frame.locator(galleryGrid).getByText('Product 055', { exact: true }).click();
    // Open details before scrolling so the gallery has its final width.
    await frame.locator('main aside').waitFor();
    const record = frame.locator(galleryGrid).getByText('Product 085', { exact: true });
    await record.scrollIntoViewIfNeeded();
    await record.click();
    await frame.locator('main aside').getByText('Product 085', { exact: true }).first().waitFor();
    const scroll = await frame
        .locator(galleryGrid)
        .locator('..')
        .evaluate(node => node.scrollTop);
    assert.ok(scroll > 0, 'Gallery needs a non-zero scroll position to test restoration');
    await checkVersions();
    await page.screenshot({ path: path.join(out, 'versions.png') });
    await openView('Explorer');
    const explorer = page.getByTestId('plugin-explorer');
    await explorer.getByText('Product 001', { exact: true }).waitFor();
    await page.screenshot({ path: path.join(out, 'explorer.png') });
    await openView('Datasets');
    await checkGallery(scroll);
    await checkWithoutConnectionList(scroll);
    console.log('Full workspace, shared table, gallery page, selection, scroll and reload without list passed');

    await sourceButton('商品图库').click();
    await page.getByRole('menuitem', { name: /Hacker News Demo/ }).click();
    await page.waitForURL(url => url.pathname.endsWith('/sql-console'));
    await sourceButton('Hacker News Demo').waitFor();
    await expect(sidebarLink('SQL Console')).toHaveAttribute('data-active', 'true');
    await sidebarLink('Explorer').waitFor();
    await checkSecondarySidebar();
    await expect(sidebarLink('Datasets')).toHaveCount(0);
    await expect(sidebarLink('Versions')).toHaveCount(0);
    await sourceButton('Hacker News Demo').click();
    await page.getByRole('menuitem', { name: /商品图库/ }).click();
    await checkGallery(scroll);
    await sourceButton('商品图库').click();
    await page.getByRole('menuitem', { name: 'Workspace', exact: true }).click();
    await page.waitForURL(url => url.pathname === root.pathname + 'connections');
    await sourceButton('Workspace').waitFor();
    await checkSecondarySidebar();
    await sidebarLink('Data Sources').waitFor();
    await expect(sidebarLink('Datasets')).toHaveCount(0);
    await expect(sidebarLink('Versions')).toHaveCount(0);
    await page
        .locator(`[data-connection-id="${connection.id}"]`)
        .getByRole('button', { name: /商品图库/ })
        .click();
    await checkGallery(scroll);
    console.log('Native DuckDB, Workspace switcher and connection card passed');
    await page.goto(new URL(connection.id + '/sql-console', root).href);
    await page
        .getByText(/access to this feature/)
        .first()
        .waitFor();
    assert.equal(await page.locator('.monaco-editor').count(), 0);
    await page.goto(new URL('apps', root).href);
    await page.getByTestId('app-' + entry.id).waitFor();
    const manage = async action => page.evaluate(([action, id]) => window.doryApps.manage(action, id), [action, entry.id]);
    const active = async () => (await listApps()).installed[0]?.manifest.version;
    const denial = await page.evaluate(async connectionId => {
        const api = window.doryApps;
        const { sessionId } = await api.open(connectionId);
        const call = () => api.call(sessionId, crypto.randomUUID(), { method: 'invoke', params: { method: 'undeclared', args: {} } }).catch(e => e.message);
        const unlisted = await call();
        await api.close(sessionId);
        return [unlisted, await call()];
    }, connection.id);
    assert.match(denial[0], /FORBIDDEN/);
    assert.match(denial[1], /SESSION_CLOSED/);
    console.log('SQL route, undeclared method and closed session denied');
    await feed(secondVersion, 3);
    await page.evaluate(() => window.doryApps.catalog());
    await manage('update');
    assert.equal(await active(), secondVersion);
    await manage('rollback');
    assert.equal(await active(), firstVersion);
    // Switch the workspace to Composed and update once more with stored browsing state.
    await feed(composedVersion, 4);
    await page.evaluate(() => window.doryApps.catalog());
    await manage('update');
    assert.equal(await active(), composedVersion);
    await feed(latestVersion, 5);
    await page.evaluate(() => window.doryApps.catalog());
    await page.reload();
    const card = page.getByTestId('app-' + entry.id);
    const update = card.getByRole('button', { name: 'Update · v' + latestVersion });
    await expect(update).toBeVisible({ timeout: 30000 });
    await expect(card.getByRole('img', { name: 'Installed', exact: true })).toHaveCount(0);
    await update.click();
    const confirm = page.getByRole('alertdialog');
    await confirm.getByText('商品图库', { exact: true }).waitFor();
    await confirm.getByRole('button', { name: 'Update', exact: true }).click();
    await expect.poll(active, { timeout: 50000 }).toBe(latestVersion);
    await expectInstalled(card);
    mode = 'composed';
    assert.equal((await listApps()).installed[0].manifest.workspace.mode, mode);
    assert.deepEqual((await listApps()).connections, [connection]);
    await checkDriverSelection(connection, entry.id);
    assert.deepEqual((await listApps()).connections, [connection]);
    await sidebarLink('Settings').click();
    await page.locator('#theme-selector').click();
    await page.getByRole('option', { name: 'Green', exact: true }).click();
    await expect(page.locator('body')).toHaveClass(/\btheme-green\b/);
    await page
        .getByRole('combobox')
        .filter({ hasText: /^(System|Light|Dark)$/ })
        .click();
    await page.getByRole('option', { name: 'Light', exact: true }).click();
    await expect(page.locator('html')).toHaveClass(/\blight\b/);
    await page.goto(target);
    await checkGallery(scroll);
    await checkStudioLogo(sourceButton('商品图库'));
    await sourceButton('商品图库').click();
    await checkStudioLogo(page.getByRole('menuitem', { name: /商品图库/ }));
    await page.screenshot({ path: path.join(out, 'source-switcher.png'), animations: 'disabled' });
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menuitem', { name: /商品图库/ })).toBeHidden();
    await checkLiveThemes(scroll);
    await checkVersions();
    await checkTheme();
    await page.screenshot({ path: path.join(out, 'composed.png') });
    await openView('Explorer');
    await explorer.getByText('Product 001', { exact: true }).waitFor();
    await explorer.getByRole('button', { name: 'categories', exact: true }).click();
    await openView('Versions', 'categories');
    await frame.locator('aside button[title="categories"][aria-pressed=true]').waitFor();
    await expect(frame.locator('tbody tr')).toHaveCount(1);
    await frame.locator('aside button[title="products"]').click();
    await openView('Datasets');
    await checkGallery(scroll);
    await checkTheme(true);
    await frame
        .locator('main aside img')
        .first()
        .evaluate(img => img.decode());
    await page.screenshot({ path: path.join(out, 'restored-gallery.png') });
    await openAppCenter(root);
    await card.waitFor();
    await manage('rollback');
    assert.equal(await active(), composedVersion);
    await page.goto(target);
    await checkGallery(scroll);
    await page.goto(new URL('apps', root).href);
    await card.waitFor();
    await manage('update');
    assert.equal(await active(), latestVersion);
    await manage('disable');
    assert.equal((await listApps()).installed[0].enabled, false);
    await expect(card.getByText('Disabled', { exact: true })).toBeVisible();
    await expect(card.getByRole('img', { name: 'Installed', exact: true })).toHaveCount(0);
    await manage('enable');
    await manage('uninstall');
    assert.equal((await listApps()).installed.length, 0);
    assert.deepEqual((await listApps()).connections[0], connection);
    await card.getByRole('button', { name: 'Install', exact: true }).waitFor();
    await reinstallFromForm(entry.id);
    assert.equal(await active(), latestVersion);
    await page.goto(target);
    await checkGallery(scroll);
    console.log('Update, rollback, disable, reinstall, composed mode and preserved connection passed');
    await stop();
    await start();
    await app.evaluate(({ protocol }) => protocol.handle('https', () => new Response(null, { status: 503 })));
    await page.waitForURL(url => url.pathname.startsWith(root.pathname), { timeout: 60000 });
    await page.goto(new URL(new URL(target).pathname, page.url()).href);
    await checkGallery(scroll);
    await checkTheme(true);
    assert.deepEqual((await listApps()).connections, [connection]);
    assert.equal(await active(), latestVersion);
    await checkStudioLogo(sourceButton('商品图库'));
    await openAppCenter(root);
    const local = page.getByTestId('app-' + entry.id);
    await checkStudioLogo(local);
    await expectInstalled(local);
    await local.getByRole('button', { name: 'More actions', exact: true }).click();
    await page.getByRole('menuitem', { name: 'New Connection', exact: true }).click();
    await checkStudioForm();
    await closeForm();
    await page.goto(new URL(new URL(target).pathname, page.url()).href);
    await checkGallery(scroll);
    // The second fixture has the same table names with distinct rows. Switching must not carry the first connection's gallery, selection or URL.
    await app.evaluate(({ dialog }, directory) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [directory] });
    }, secondDirectory);
    const second = await page.evaluate(async appId => {
        const { handle } = await window.doryApps.chooseDirectory();
        return window.doryApps.saveConnection({ appId, name: 'Second catalog', handle });
    }, entry.id);
    assert.notEqual(second.id, connection.id);
    await sourceButton('商品图库').click();
    await page.getByRole('menuitem', { name: /Second catalog/ }).click();
    await sourceButton('Second catalog').getByRole('img', { name: 'Connected' }).waitFor();
    const secondFrame = studioFrame();
    await secondFrame.locator('aside button[title="categories"][aria-pressed=true]').waitFor();
    await secondFrame.getByRole('cell', { name: 'Home', exact: true }).click();
    await page.mouse.move(1, 1);
    const highlight = await checkTheme();
    await expect(secondFrame.locator('main table tr[aria-selected=true]')).toHaveCSS('background-color', highlight);
    const disabled = secondFrame.getByRole('button', { name: 'Find similar', exact: true });
    await expect(disabled).toBeDisabled();
    await expect(disabled).toHaveCSS('background-color', await sidebarLink('Datasets').evaluate(node => getComputedStyle(node).backgroundColor));
    await page.screenshot({ path: path.join(out, 'theme-categories.png') });
    await secondFrame.locator('aside button[title="products"]').click();
    await secondFrame.getByText('Product 1001', { exact: true }).waitFor();
    await expect(secondFrame.locator(galleryGrid + ', main aside')).toHaveCount(0);
    await sourceButton('Second catalog').click();
    await page.getByRole('menuitem', { name: /商品图库/ }).click();
    await checkGallery(scroll);
    assert.equal(contents(secondDirectory), secondBefore);
    console.log('Independent connection names, rows and browsing state passed');
    if (option === '--preview') {
        console.log('Preview uses the generated sample in a temporary profile. Press Enter to finish acceptance and remove this profile.');
        await new Promise(resolve => {
            process.stdin.once('data', resolve);
            app.once('close', resolve);
        });
        process.stdin.pause();
        if (page.isClosed()) app = null;
    }
    await stop();
    assert.equal(contents(directory), dataBefore);
    if (bundle) assert.equal(verifyBundle(), fingerprint);
    console.log('Restart with offline catalog and unchanged database files passed');
    if (bundle) console.log('Host signature and executable fingerprint verified', fingerprint);
}

try {
    await prepare();
    await run();
} catch (error) {
    if (page) {
        console.log((await body()).slice(-970));
        await page.screenshot({ path: path.join(out, 'failure.png'), timeout: 4000 }).catch(() => {});
        console.log('url', page.url());
        for (const f of page.frames().slice(1))
            console.log(
                'frame',
                f.url(),
                (
                    await f
                        .locator('body')
                        .innerText({ timeout: 1200 })
                        .catch(() => '')
                ).slice(0, 350),
            );
    }
    throw error;
} finally {
    await stop();
    if (web && web.exitCode === null) {
        const stopped = once(web, 'exit');
        web.kill('SIGTERM');
        await stopped;
    }
    if (profile && path.basename(profile) === id) await rm(profile, { recursive: true, force: true });
    await rm(scratch, { recursive: true, force: true });
}
