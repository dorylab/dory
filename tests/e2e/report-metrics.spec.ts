import { expect } from '@playwright/test';
import { expectAppHealthy, test } from './fixtures';

test('Report metrics are private and scoped to the active organization', async ({ page }) => {
    const context = await page.request.get('/api/organization/access');
    expect(context.ok()).toBe(true);
    const {
        data: { access },
    } = await context.json();
    const endpoint = '/api/report-metrics';
    const request = (id: string) => page.request.get(endpoint, { headers: { 'x-dory-organization-id': id } });
    expect((await request('different-workspace')).status()).toBe(403);
    const response = await request(access.organizationId);
    expect(response.status()).toBe(200);
    expect(response.headers()['cache-control']).toContain('no-store');
    const data = await response.json();
    expect(Object.keys(data).sort()).toEqual(['delivery', 'filters', 'queue', 'refresh', 'reports', 'saves', 'since', 'until']);
    const { since, until, ...metrics } = data;
    expect(Date.parse(until) - Date.parse(since)).toBe(30 * 86_400_000);
    for (const group of Object.values(metrics)) {
        for (const value of Object.values(group ?? {})) expect(value === null || typeof value === 'number').toBe(true);
    }
});

const counts = {
    since: '2026-11-27T12:00:00.000Z',
    until: '2026-12-27T12:00:00.000Z',
    reports: { created: 4, reopened: 3 },
    saves: { attempts: 9, failed: 1, conflicts: 2 },
    filters: { attempts: 3, failed: 0, mismatches: 1 },
    queue: { items: 10, repeated: 1 },
    refresh: { runs: 2, meanSeconds: 12, maxSeconds: 21 },
    delivery: { attempts: 5, failed: 1, unknown: 2 },
};

test('Report tabs keep filters and history separate and load metrics only when opened', async ({ page, appErrors }) => {
    let calls = 0;
    await page.route('**/api/report-metrics', route => {
        calls++;
        return route.fulfill({ json: counts });
    });
    await page.route('**/api/work-documents**', route => route.fulfill({ json: { documents: [] } }));
    await page.route('**/api/shared-reader**', route => route.fulfill({ json: { items: [] } }));
    await page.route('**/api/report-automation**', route => route.fulfill({ json: { jobs: [], accounts: [], sources: [], admin: false, enabled: true } }));
    await page.goto('/');
    await page.waitForURL(/\/[^/]+\/(work|connections)$/);
    const reports = '/' + new URL(page.url()).pathname.split('/')[1] + '/reports';
    await page.goto(reports);
    const mine = page.getByRole('tab', { name: 'My reports', exact: true });
    const shared = page.getByRole('tab', { name: 'Shared with me', exact: true });
    const automation = page.getByRole('tab', { name: /^Schedules & inbox/ });
    const inbox = page.getByRole('tab', { name: /^Inbox/ });
    const search = page.getByRole('textbox', { name: 'Search reports…' });
    const checkMetrics = async (initial: number) => {
        const url = page.url();
        expect(calls).toBe(initial);
        await page.getByRole('button', { name: 'Run metrics', exact: true }).click();
        await expect(page.getByTestId('report-metrics')).toContainText('75%');
        expect(calls).toBe(initial + 1);
        await page.keyboard.press('Escape');
        await expect(page.getByRole('dialog')).toHaveCount(0);
        await expect(page).toHaveURL(url);
    };

    await expect(mine).toHaveAttribute('aria-selected', 'true');
    await search.fill('Olist');
    await expect(page).toHaveURL(url => url.searchParams.get('q') === 'Olist');
    await checkMetrics(0);
    await mine.focus();
    await mine.press('ArrowRight');
    await expect(shared).toBeFocused();
    await expect(mine).toHaveAttribute('aria-selected', 'true');
    await shared.press('Enter');
    await expect(shared).toHaveAttribute('aria-selected', 'true');
    await expect(page).toHaveURL(url => url.pathname === reports + '/shared' && !url.searchParams.has('q'));
    await expect(search).toHaveCount(0);
    await checkMetrics(1);
    await automation.click();
    await expect(page.getByRole('tab', { name: 'Schedules', exact: true })).toHaveAttribute('aria-selected', 'true');
    await expect(page).toHaveURL(url => url.pathname === reports && url.searchParams.get('tab') === 'automation');
    await inbox.click();
    await expect(page).toHaveURL(url => url.searchParams.get('view') === 'inbox');
    await checkMetrics(2);
    await expect(inbox).toHaveAttribute('aria-selected', 'true');
    await page.goBack();
    await expect(page.getByRole('tab', { name: 'Schedules', exact: true })).toHaveAttribute('aria-selected', 'true');
    await page.goForward();
    await expect(inbox).toHaveAttribute('aria-selected', 'true');
    await mine.click();
    await expect(search).toHaveValue('Olist');
    await expect(page).toHaveURL(url => url.pathname === reports && url.searchParams.get('q') === 'Olist' && !url.searchParams.has('view'));
    await search.fill('Olist Brasil');
    await automation.click();
    await expect(inbox).toHaveAttribute('aria-selected', 'true');
    await expect(page).toHaveURL(url => url.searchParams.get('view') === 'inbox' && !url.searchParams.has('q'));
    await page.goBack();
    await expect(search).toHaveValue('Olist Brasil');
    await page.setViewportSize({ width: 390, height: 844 });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    expect(calls).toBe(3);
    await expectAppHealthy(appErrors);
});

test('Reports shows real counts separately from missing samples and clears stale values on access errors', async ({ page, appErrors }) => {
    let calls = 0;
    await page.route('**/api/report-metrics', route => {
        calls++;
        if (calls === 1) return route.fulfill({ json: counts });
        if (calls === 2)
            return route.fulfill({ json: { ...counts, reports: { created: 0, reopened: 0 }, queue: null, refresh: { runs: 0, meanSeconds: null, maxSeconds: null } } });
        return route.fulfill({ status: 403 });
    });
    await page.route('**/api/work-documents**', route => route.fulfill({ json: { documents: [] } }));
    await page.route('**/api/report-automation**', route => route.fulfill({ json: { jobs: [], enabled: true } }));
    await page.goto('/');
    await page.waitForURL(/\/[^/]+\/(work|connections)$/);
    const org = new URL(page.url()).pathname.split('/')[1];
    await page.goto('/' + org + '/reports');
    const button = page.getByRole('button', { name: 'Run metrics', exact: true });
    await expect(button).toBeVisible();
    expect(calls).toBe(0);
    await button.click();
    const dialog = page.getByRole('dialog');
    const list = dialog.getByTestId('report-metrics');
    for (const value of ['75%', '9 total', '2 conflicts', '1 repeated', '1 mismatch', 'avg 12s', '2 unverified']) await expect(list).toContainText(value);
    await page.setViewportSize({ width: 390, height: 844 });
    await expect.poll(() => dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    const reload = dialog.getByRole('button', { name: 'Reload metrics' });
    await reload.click();
    await expect(list.getByText('No observations')).toHaveCount(2);
    await expect(list).not.toContainText('Repeated queue admissions');
    await reload.click();
    await expect(dialog.getByRole('alert')).toBeVisible();
    await expect(list).toHaveCount(0);
    await expectAppHealthy(appErrors);
});

test('The standalone Report reader marks a successful report view separately from library queries', async ({ page, appErrors }) => {
    const createdAt = '2026-12-27T12:00:00.000Z';
    const document = {
        id: 'metrics-reader',
        title: 'Saved totals',
        revision: 1,
        version: 1,
        scope: { connectionIds: [] },
        chatId: null,
        status: 'ready',
        createdAt,
        updatedAt: createdAt,
        archivedAt: null,
        content: { markdown: 'Recorded in the source workspace.', visuals: [], evidence: [], knowledge: [] },
    };
    const views: string[] = [];
    await page.route('**/api/work-documents**', route => {
        const request = route.request();
        const path = new URL(request.url()).pathname;
        if (path === '/api/work-documents/metrics-reader') {
            views.push(request.headers()['x-dory-report-view']);
            return route.fulfill({ json: { document, versions: [{ revision: 1, source: 'user', createdAt }] } });
        }
        if (path === '/api/work-documents') {
            expect(request.headers()['x-dory-report-view']).toBeUndefined();
            return route.fulfill({ json: { documents: [document] } });
        }
        return route.fulfill({ json: { edits: [], shares: [] } });
    });
    await page.route('**/api/report-automation**', route => route.fulfill({ json: { jobs: [], enabled: true } }));
    await page.goto('/');
    await page.waitForURL(/\/[^/]+\/(work|connections)$/);
    const org = new URL(page.url()).pathname.split('/')[1];
    await page.goto('/' + org + '/reports');
    await expect(page.getByText('Saved totals', { exact: true }).first()).toBeVisible();
    expect(views).toEqual([]);
    await page.goto('/' + org + '/reports/metrics-reader');
    await expect(page.getByRole('heading', { name: 'Saved totals' })).toBeVisible();
    expect(views.length).toBeGreaterThan(0);
    expect(views.every(view => view === 'standalone')).toBe(true);
    await expectAppHealthy(appErrors);
});
