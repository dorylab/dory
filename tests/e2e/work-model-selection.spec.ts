import { exerciseWorkReasoning } from './helpers/work-reasoning';
import { expect, test } from '@playwright/test';

test('Work checks for a model before uploading attachments or starting a conversation', async ({ page }) => {
    const models: { id: string; modelId: string; label: string }[] = [];
    await page.route('**/api/data-agent', route => route.fulfill({ json: { connections: [], models: [], sessions: [] } }));
    await page.route('**/api/data-agent?view=ai-models', route =>
        route.fulfill({ json: { userId: 'viewer', organizationId: 'test-org', defaultModelLabel: null, defaultModelKey: null, aiModelOptions: models } }),
    );
    await page.route('**/api/ai/availability?purpose=work', route => route.fulfill({ json: { status: 'missing', canManage: false } }));
    const posted: string[] = [];
    await page.route('**/api/chat/attachments', route => {
        posted.push('upload');
        return route.fulfill({
            json: { file: { type: 'file', filename: 'notes.md', mediaType: 'text/markdown', byteSize: 15, url: `/api/chat/attachments/${crypto.randomUUID()}` } },
        });
    });
    await page.route('**/api/chat', route => {
        posted.push(route.request().postDataJSON().workModelConfigId);
        return route.fulfill({ contentType: 'text/event-stream', body: 'data: [DONE]\n\n' });
    });
    await page.goto('/');
    await page.waitForURL(/\/[^/]+\/(work|connections)$/);
    await page.goto(`/${new URL(page.url()).pathname.split('/')[1]}/work`);
    const composer = page.getByTestId('agent-composer');
    const input = composer.getByRole('textbox');
    await input.fill('Keep this draft');
    await composer
        .locator('input[type=file]')
        .first()
        .setInputFiles({ name: 'notes.md', mimeType: 'text/markdown', buffer: Buffer.from('# Private notes') });
    await expect(composer.getByText('notes.md', { exact: true })).toBeVisible();
    await composer.getByRole('button', { name: 'Send', exact: true }).click();
    const notice = page.getByTestId('ai-setup-notice');
    await expect(notice).toBeVisible();
    await expect(notice.getByText('Go to settings')).toHaveCount(0);
    await expect(input).toHaveText('Keep this draft');
    await expect(composer.getByText('notes.md', { exact: true })).toBeVisible();
    expect(posted).toEqual([]);

    // A configured non-default model remains selectable without permission to edit team settings.
    models.push({ id: 'org-provider', modelId: 'local', label: 'My custom model' });
    await composer.getByRole('button', { name: 'AI model', exact: true }).click();
    await page.getByRole('option', { name: 'My custom model' }).click();
    await expect(notice).toHaveCount(0);
    await expect(input).toHaveText('Keep this draft');
    expect(posted).toEqual([]);
    await composer.getByRole('button', { name: 'Send', exact: true }).click();
    await expect.poll(() => posted).toEqual(['upload', 'org-provider']);
    await expect(composer.getByText('notes.md', { exact: true })).toHaveCount(0);
});

test('Work remembers a device preference, restores each session, and preserves a rejected draft', async ({ page }) => {
    const models = [
        { id: 'system/cloudflare', modelId: 'custom-kimi/a', label: 'Kimi · A', family: 'Moonshot AI', baseModel: 'custom-kimi/a', providerLabel: 'Cloudflare Gateway' },
        { id: 'system/cloudflare', modelId: 'custom-glm/b', label: 'GLM · B', family: 'Z.ai', baseModel: 'custom-kimi/a', providerLabel: 'Cloudflare Gateway' },
    ];
    const session = {
        id: 'model-test-history',
        type: 'global',
        title: 'History',
        connectionId: null,
        workModelConfigId: 'system/cloudflare' as string | null,
        workModelId: 'custom-glm/b' as string | null,
    };
    let options = [
        ...models,
        { ...models[0], modelId: 'text-only', label: 'Text only', supportsTools: false },
        { ...models[0], modelId: 'openai/o3', label: 'Retired', unavailable: true },
    ];
    let requestModel: string | null | undefined;
    await page.route('**/api/data-agent', route => route.fulfill({ json: { connections: [], models: [], sessions: [session] } }));
    await page.route('**/api/data-agent?view=ai-models', route =>
        route.fulfill({
            json: { userId: 'viewer', organizationId: 'test-org', defaultModelLabel: 'System', aiModelOptions: options },
        }),
    );
    await page.route(`**/api/chat/session/${session.id}`, route => {
        if (route.request().method() === 'PATCH') {
            session.workModelConfigId = route.request().postDataJSON().workModelConfigId;
            session.workModelId = route.request().postDataJSON().workModelId;
            return route.fulfill({ json: { workModelConfigId: session.workModelConfigId, workModelId: session.workModelId } });
        }
        return route.fulfill({ json: { code: 0, data: { session, messages: [] } } });
    });
    await page.route('**/api/chat', route => {
        expect(route.request().postDataJSON().workModelConfigId).toBe('system/cloudflare');
        requestModel = route.request().postDataJSON().workModelId;
        options = models.slice(0, 1);
        return route.fulfill({ status: 409, json: { error: 'WORK_MODEL_UNAVAILABLE' } });
    });
    await page.goto('/');
    await page.waitForURL(/\/[^/]+\/(work|connections)$/);
    const work = `/${new URL(page.url()).pathname.split('/')[1]}/work`;
    const picker = page.getByRole('button', { name: 'AI model', exact: true });
    await page.goto(work);
    await expect(picker).toHaveText('Default · System');
    await picker.click();
    const dialog = page.getByRole('dialog', { name: 'AI model' });
    await expect(dialog.getByRole('group', { name: 'Moonshot AI' })).toBeVisible();
    await expect(dialog.getByRole('option', { name: /Text only.*Tool calling unsupported/ })).toHaveAttribute('aria-disabled', 'true');
    await expect(dialog.getByRole('option', { name: /Retired.*Model unavailable/ })).toHaveAttribute('aria-disabled', 'true');
    await dialog.getByRole('combobox').fill('Moonshot');
    await expect(page.getByRole('option', { name: models[1].label })).toHaveCount(0);
    await page.getByRole('option', { name: models[0].label }).click();
    await page.reload();
    await expect(picker).toHaveText(models[0].label);
    await page.goto(`${work}?chat=${session.id}`);
    await expect(picker).toHaveText(models[1].label);

    const composer = page.getByTestId('agent-composer');
    const input = composer.getByRole('textbox');
    const send = composer.getByRole('button', { name: 'Send', exact: true });
    await input.fill('Keep this analysis draft');
    await send.click();
    await expect.poll(() => requestModel).toBe('custom-glm/b');
    await expect(picker).toContainText('Model unavailable');
    await expect(send).toBeDisabled();
    await expect(input).toHaveText('Keep this analysis draft');
    await expect(page.getByTestId('ai-setup-notice')).toHaveCount(0);
    await expect(page.getByText(/WORK_MODEL_UNAVAILABLE/)).toHaveCount(0);
    await page.goto(work);
    await expect(picker).toHaveText(models[0].label);
    await page.goto(`${work}?chat=${session.id}`);
    await expect(picker).toContainText('Model unavailable');
    await picker.click();
    await page.getByRole('option', { name: 'Default · System' }).click();
    await expect.poll(() => session.workModelConfigId).toBe(null);
    await page.reload();
    await expect(picker).toHaveText('Default · System');
    await page.goto(work);
    await expect(picker).toHaveText('Default · System');
});

test('the Work API rejects an unknown model before creating a conversation', async ({ request }) => {
    const chatId = crypto.randomUUID();
    const catalog = await request.get('/api/data-agent?view=ai-models');
    expect(catalog.ok()).toBe(true);
    const { aiModelOptions } = await catalog.json();
    expect(Array.isArray(aiModelOptions)).toBe(true);
    for (const option of aiModelOptions)
        expect(Object.keys(option).sort()).toEqual([
            'baseModel',
            ...('family' in option ? ['family'] : []),
            'id',
            'label',
            'modelId',
            'providerLabel',
            'reasoningLevels',
            ...('supportsTools' in option ? ['supportsTools'] : []),
            ...('unavailable' in option ? ['unavailable'] : []),
        ]);
    const invalidEffort = await request.post('/api/chat', {
        data: {
            chatId,
            analysisScope: { connectionIds: [] },
            messages: [{ id: crypto.randomUUID(), role: 'user', parts: [{ type: 'text', text: 'Check availability' }] }],
            workModelConfigId: null,
            workReasoningEffort: 'invalid',
        },
    });
    expect(invalidEffort.status()).toBe(400);
    const response = await request.post('/api/chat', {
        data: {
            chatId,
            analysisScope: { connectionIds: [] },
            messages: [{ id: crypto.randomUUID(), role: 'user', parts: [{ type: 'text', text: 'Check availability' }] }],
            workModelConfigId: 'absent-' + chatId,
        },
    });
    expect(response.status()).toBe(409);
    expect(await response.json()).toEqual({ error: 'WORK_MODEL_UNAVAILABLE' });
    const { sessions } = await (await request.get('/api/data-agent')).json();
    expect(sessions.some((session: { id: string }) => session.id === chatId)).toBe(false);
});

test('Work immediately shows the first message and follow-ups while waiting for a reply', async ({ page }) => {
    const availability = Promise.withResolvers<void>();
    const replies = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    let requests = 0;
    await page.route('**/api/data-agent', route => route.fulfill({ json: { connections: [], models: [], sessions: [] } }));
    await page.route('**/api/data-agent?view=ai-models', route =>
        route.fulfill({ json: { userId: 'viewer', organizationId: 'test-org', defaultModelLabel: 'System', aiModelOptions: [] } }),
    );
    await page.route('**/api/ai/availability?purpose=work', async route => {
        await availability.promise;
        await route.fulfill({ json: { status: 'ready', canManage: true } });
    });
    await page.route('**/api/chat', async route => {
        const index = requests++;
        await replies[index].promise;
        const chunks = [
            { type: 'text-start', id: 'answer' },
            { type: 'text-delta', id: 'answer', delta: 'Reply ' + index },
            { type: 'text-end', id: 'answer' },
        ];
        await route.fulfill({ contentType: 'text/event-stream', body: chunks.map(chunk => 'data: ' + JSON.stringify(chunk) + '\n\n').join('') + 'data: [DONE]\n\n' });
    });
    await page.goto('/');
    await page.waitForURL(/\/[^/]+\/(work|connections)$/);
    await page.goto(`/${new URL(page.url()).pathname.split('/')[1]}/work`);
    const composer = page.getByTestId('agent-composer');
    const input = composer.getByRole('textbox');
    const pending = page.getByTestId('work-response-pending');
    for (const [index, question] of ['First question', 'Follow-up question'].entries()) {
        await input.fill(question);
        await composer.getByRole('button', { name: 'Send', exact: true }).click();
        await expect(input).toHaveText('');
        await expect(page.getByText(question, { exact: true })).toBeVisible();
        await expect(pending).toContainText('Working for');
        await expect(page.getByTestId('chat-analysis-process')).toHaveCount(1);
        const spinner = await pending.locator('svg[role=status]').elementHandle();
        if (!index) availability.resolve();
        await expect.poll(() => requests).toBe(index + 1);
        await expect(input).toHaveText('');
        await expect(pending).toBeVisible();
        expect(await spinner.evaluate(node => node.isConnected)).toBe(true);
        await expect(page.getByText(question, { exact: true })).toHaveCount(1);
        replies[index].resolve();
        await expect(page.getByText('Reply ' + index, { exact: true })).toBeVisible();
        await expect(pending).toHaveCount(0);
    }
});

test('Work adapts reasoning controls to the selected model and clears the previous effort', async ({ page }) => {
    await page.goto('/');
    await page.waitForURL(/\/[^/]+\/(work|connections)$/);
    await exerciseWorkReasoning(page);
});

test('Work keeps the most recent effort visible while earlier changes are saving', async ({ page }) => {
    const session = { id: 'slow-effort', type: 'global', title: 'Slow save', connectionId: null, workModelConfigId: 'test', workModelId: 'o3', workReasoningEffort: 'low' };
    const model = { id: 'test', modelId: 'o3', label: 'O3', reasoningLevels: ['low', 'medium', 'high'] };
    const first = Promise.withResolvers<void>();
    const saved: string[] = [];
    await page.route('**/api/data-agent', route => route.fulfill({ json: { connections: [], models: [], sessions: [session] } }));
    await page.route('**/api/data-agent?view=ai-models', route => route.fulfill({ json: { userId: 'viewer', organizationId: 'test-org', aiModelOptions: [model] } }));
    await page.route('**/api/chat/session/slow-effort', async route => {
        if (route.request().method() !== 'PATCH') return route.fulfill({ json: { code: 0, data: { session, messages: [] } } });
        const level = route.request().postDataJSON().workReasoningEffort;
        if (level === 'medium') await first.promise;
        saved.push(level);
        session.workReasoningEffort = level;
        await route.fulfill({ json: session });
    });
    await page.goto('/');
    await page.waitForURL(/\/[^/]+\/(work|connections)$/);
    await page.goto('/' + new URL(page.url()).pathname.split('/')[1] + '/work?chat=slow-effort');
    const picker = page.getByTestId('agent-composer').getByRole('button', { name: 'AI model' });
    await picker.click();
    const slider = page.getByRole('slider', { name: 'Reasoning effort' });
    await expect(slider).toHaveAttribute('aria-valuetext', 'Low');
    const pending = page.waitForRequest(r => r.method() === 'PATCH' && r.url().endsWith('/slow-effort'));
    await slider.press('ArrowRight');
    await pending;
    await expect(picker).toBeEnabled();
    await expect(slider).toHaveAttribute('aria-valuetext', 'Medium');
    await slider.press('ArrowRight');
    await expect(slider).toHaveAttribute('aria-valuetext', 'High');
    const changes = await slider.evaluateHandle(el => {
        const values: string[] = [];
        new MutationObserver(() => values.push(el.getAttribute('aria-valuetext') ?? '')).observe(el, { attributeFilter: ['aria-valuetext'] });
        return values;
    });
    first.resolve();
    await expect.poll(() => saved).toEqual(['medium', 'high']);
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    expect(await changes.jsonValue()).toEqual([]);
    await expect(slider).toHaveAttribute('aria-valuetext', 'High');
    await page.reload();
    await expect(picker).toContainText('High');
});
