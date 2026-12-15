import { expect, test } from '@playwright/test';
import { releaseAlbumStorageKey } from '../../apps/web/components/release-album/edition';
import en from '../../packages/i18n/src/locales/en.json';
import es from '../../packages/i18n/src/locales/es.json';
import ja from '../../packages/i18n/src/locales/ja.json';
import zh from '../../packages/i18n/src/locales/zh.json';

test('a new edition opens on a report deep link, remembers dismissal and returns focus on replay', async ({ page }) => {
    test.setTimeout(180_000);
    await page.goto('/');
    const org = new URL(page.url()).pathname.split('/')[1];
    const { user } = await (await page.request.get('/api/auth/get-session')).json();
    const key = releaseAlbumStorageKey(user.id);
    await page.evaluate(
        ({ key, otherUserKey, userId }) => {
            localStorage.removeItem(key);
            localStorage.setItem(JSON.stringify(['dory-release-album', userId, 'previous-edition']), 'seen');
            localStorage.setItem(otherUserKey, 'seen');
        },
        { key, otherUserKey: releaseAlbumStorageKey('other-user'), userId: user.id },
    );
    const doc = {
        id: 'album-report',
        title: 'November revenue review',
        status: 'ready',
        revision: 1,
        content: { markdown: 'November revenue fell 20%.', visuals: [], evidence: [], knowledge: [] },
    };
    await page.route('**/api/work-documents/album-report*', route => route.fulfill({ json: { document: doc, versions: [] } }));
    const path = `/${org}/reports/album-report?revision=1`;
    await page.goto(path, { waitUntil: 'domcontentloaded' });
    const album = page.getByTestId('release-album');
    await expect(album).toBeVisible();
    await expect(album.getByRole('button', { name: en.ReleaseAlbum.Previous })).toBeDisabled();
    await album.getByRole('button', { name: en.ReleaseAlbum.Next }).click();
    await expect(album.getByRole('heading', { name: en.ReleaseAlbum.Report.Title })).toBeVisible();
    await page.keyboard.press('ArrowLeft');
    await expect(album.getByRole('heading', { name: en.ReleaseAlbum.Work.Title })).toBeVisible();
    await album.getByRole('button', { name: 'Go to page 3' }).click();
    await page.keyboard.press('ArrowRight');
    await album.getByRole('button', { name: en.ReleaseAlbum.Start }).click();
    await expect(album).toHaveCount(0);
    await expect(page).toHaveURL(url => url.pathname + url.search === path);
    await expect(page.getByRole('heading', { name: doc.title })).toBeVisible();
    await expect.poll(() => page.evaluate(key => localStorage.getItem(key), key)).toBe('seen');
    await page.reload();
    const help = page.getByRole('button', { name: en.AppSidebar.HelpCommunity, exact: true });
    await help.click();
    await page.getByRole('button', { name: en.ReleaseAlbum.Label, exact: true }).click();
    await expect(album.getByRole('heading', { name: en.ReleaseAlbum.Work.Title })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(help).toBeFocused();
    await expect(page).toHaveURL(url => url.pathname + url.search === path);

    const settings = en.DoryUI.Settings;
    await page.getByRole('link', { name: settings.Title, exact: true }).click();
    await page.getByRole('link', { name: settings.Categories.About.Label, exact: true }).click();
    await expect(page).toHaveURL(/\/settings\/about$/);
    const aboutUrl = page.url();
    const changelog = page.getByRole('button', { name: settings.About.Changelog, exact: true });
    await changelog.click();
    await expect(album.getByRole('heading', { name: en.ReleaseAlbum.Work.Title })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(changelog).toBeFocused();
    await expect(page).toHaveURL(aboutUrl);
});

test.describe('first visit across organizations', () => {
    test.use({ storageState: { cookies: [], origins: [] } });

    test('dismissing early in one organization carries over to the next', async ({ page, baseURL }) => {
        const headers = { Origin: baseURL! };
        // Team creation requires a registered account.
        const account = await page.request.post('/api/auth/sign-up/email', {
            headers,
            data: { name: 'Album owner', email: 'album-' + crypto.randomUUID() + '@example.test', password: 'Album-test-12345' },
        });
        expect(account.ok()).toBeTruthy();
        const [personal] = await (await page.request.get('/api/auth/organization/list')).json();
        const initial = await page.request.post('/api/auth/organization/set-active', { headers, data: { organizationId: personal.id } });
        expect(initial.ok()).toBeTruthy();
        await page.goto('/' + personal.slug + '/connections');
        const album = page.getByTestId('release-album');
        await expect(album).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(album).toHaveCount(0);

        const created = await page.request.post('/api/organizations/create', { headers, data: { name: 'Album test workspace', slug: 'album-' + crypto.randomUUID() } });
        expect(created.ok()).toBeTruthy();
        const { id, slug } = await created.json();
        const active = await page.request.post('/api/auth/organization/set-active', { headers, data: { organizationId: id } });
        expect(active.ok()).toBeTruthy();
        await page.goto(`/${slug}/connections`);
        await expect(page).toHaveURL(url => url.pathname === `/${slug}/connections`);
        await page.getByRole('button', { name: en.AppSidebar.HelpCommunity, exact: true }).click();
        await page.getByRole('button', { name: en.ReleaseAlbum.Label }).click();
        await expect(album.getByRole('heading', { name: en.ReleaseAlbum.Work.Title })).toBeVisible();
    });
});

test('the active demonstration plays silently and honors playback and motion preferences', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.goto('/');
    await page.getByRole('button', { name: en.AppSidebar.HelpCommunity, exact: true }).click();
    await page.getByRole('button', { name: en.ReleaseAlbum.Label, exact: true }).click();
    const album = page.getByTestId('release-album');
    const video = album.locator('video');
    const pause = album.getByRole('button', { name: en.ReleaseAlbum.PauseDemo });
    const play = album.getByRole('button', { name: en.ReleaseAlbum.PlayDemo });
    await expect(pause).toBeVisible();
    await expect.poll(() => video.evaluate(element => element.muted && element.currentTime > 0)).toBe(true);
    await pause.click();
    await expect(play).toBeVisible();
    await expect.poll(() => video.evaluate(element => element.paused)).toBe(true);
    const originalVideo = await video.elementHandle();
    await page.keyboard.press('ArrowRight');
    await expect(album.getByRole('heading', { name: en.ReleaseAlbum.Report.Title })).toBeVisible();
    await expect(album.getByRole('button', { name: en.ReleaseAlbum.Next })).toBeFocused();
    expect(await originalVideo?.evaluate(element => element.isConnected)).toBe(false);
    await expect(video).not.toHaveAttribute('src');
    await play.click();
    await expect(pause).toBeVisible();
    await expect(video).toHaveAttribute('src', /report\.webm$/);
    await album.getByRole('button', { name: en.ReleaseAlbum.Next }).click();
    await expect(pause).toBeVisible();
    await expect(video).toHaveAttribute('src', /workspace\.webm$/);

    await page.keyboard.press('Escape');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.getByRole('button', { name: en.AppSidebar.HelpCommunity, exact: true }).click();
    await page.getByRole('button', { name: en.ReleaseAlbum.Label, exact: true }).click();
    await expect(play).toBeVisible();
    await expect(video).not.toHaveAttribute('src');
    await expect(album.getByRole('img', { name: en.ReleaseAlbum.Work.Image })).toBeVisible();
    await play.click();
    await expect(pause).toBeVisible();
});

for (const [locale, messages] of Object.entries({ en, zh, ja, es })) {
    test(`${locale}: album pages fit the viewport and load their bundled screenshots`, async ({ page, context, baseURL }, testInfo) => {
        const narrow = locale === 'zh' || locale === 'es';
        await page.setViewportSize(narrow ? { width: 360, height: 640 } : { width: 1280, height: 800 });
        const theme = locale === 'ja' || locale === 'es' ? 'dark' : 'light';
        await page.addInitScript(theme => localStorage.setItem('theme', theme), theme);
        await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
        await context.addCookies([{ name: 'locale', value: locale, url: baseURL! }]);
        const { user } = await (await page.request.get('/api/auth/get-session')).json();
        const key = releaseAlbumStorageKey(user.id);
        await page.goto('/');
        await page.evaluate(key => localStorage.removeItem(key), key);
        await page.reload();
        const album = page.getByTestId('release-album');
        for (const [index, slide] of [messages.ReleaseAlbum.Work, messages.ReleaseAlbum.Report, messages.ReleaseAlbum.Workspace].entries()) {
            const heading = album.getByRole('heading', { name: slide.Title });
            await expect(heading).toBeInViewport();
            const shot = album.getByRole('img', { name: slide.Image });
            await expect.poll(() => shot.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true);
            const button = album.getByRole('button', { name: index === 2 ? messages.ReleaseAlbum.Start : messages.ReleaseAlbum.Next, exact: true });
            await expect(button).toBeInViewport({ ratio: 1 });
            if (index === 0) await album.screenshot({ path: testInfo.outputPath('release-album.png') });
            if (narrow && index === 0) {
                const session = await context.newCDPSession(page);
                const box = (await shot.boundingBox())!;
                const x = box.x + box.width * 0.85,
                    y = box.y + box.height / 2;
                await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
                for (const fraction of [0.6, 0.4, 0.15]) {
                    await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: box.x + box.width * fraction, y }] });
                }
                await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
                await session.detach();
            } else if (index < 2) await button.click();
        }
        await album.getByRole('button', { name: messages.ReleaseAlbum.Close }).click();
        await expect.poll(() => page.evaluate(key => localStorage.getItem(key), key)).toBe('seen');
    });
}
