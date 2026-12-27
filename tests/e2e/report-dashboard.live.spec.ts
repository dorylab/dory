import { expect } from '@playwright/test';

import { test } from './fixtures';

test('Work creates a real Orbit Coffee dashboard and keeps its layout after reload', async ({ page }) => {
    test.skip(process.env.DORY_E2E_LIVE_MODEL !== '1', 'Requires a configured real model.');
    test.setTimeout(320000);
    await page.goto('/');
    await page.waitForURL(/\/[^/]+\/(work|connections)$/);
    const organization = new URL(page.url()).pathname.split('/')[1];
    await page.goto(`/${organization}/work`);
    const composer = page.getByTestId('agent-composer');
    const rows = [
        'city,completed_orders,revenue,gross_profit',
        '杭州,18646,704075.40,461860.40',
        '深圳,18326,694786.20,456344.20',
        '成都,18379,695968.20,457073.20',
        '北京,18056,686844.40,450628.40',
        '上海,17863,681255.20,446686.20',
    ];
    await composer
        .locator('input[type=file]')
        .first()
        .setInputFiles({ name: 'orbit-coffee.csv', mimeType: 'text/csv', buffer: Buffer.from(rows.join('\n')) });
    await composer
        .getByRole('textbox')
        .fill('生成经营分析 Dashboard。仅使用附件 Orbit Coffee 五个城市的汇总数据，执行只读 SQL。展示全国实收总额指标卡、城市实收柱状图和城市汇总表，保存到 Report。');
    const request = page.waitForResponse(response => response.url().endsWith('/api/chat') && response.request().method() === 'POST');
    await composer.getByRole('button', { name: /^(Send|发送)$/ }).click();
    const response = await request;
    expect(response.ok()).toBeTruthy();
    await response.finished();
    const chatId = new URL(page.url()).searchParams.get('chat');
    expect(chatId).toBeTruthy();
    const list = await (await page.request.get(`/api/work-documents?chatId=${chatId}`)).json();
    expect(list.documents).toHaveLength(1);
    const { document } = await (await page.request.get(`/api/work-documents/${list.documents[0].id}`)).json();
    expect(document.status).toBe('ready');
    expect(document.content.layouts.defaultLayout).toBe('dashboard');
    const totals = document.content.evidence.flatMap((item: { rows: Record<string, unknown>[] }) => item.rows.flatMap(row => Object.values(row).map(Number)));
    expect(totals.some((v: number) => Math.abs(v - 3462929.4) < 0.01)).toBeTruthy();
    await page.goto(`/${organization}/reports/${document.id}`);
    await expect(page.getByTestId('report-layout-dashboard')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('[data-visual]').first()).toBeVisible();
    await page.reload();
    await expect(page.getByTestId('report-layout-dashboard')).toHaveAttribute('aria-pressed', 'true');
});
