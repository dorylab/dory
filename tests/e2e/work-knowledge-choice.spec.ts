import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import Database from 'better-sqlite3';

// No shared auth, workspace data, AI credential or billable generation is needed.
test.use({ storageState: { cookies: [], origins: [] }, locale: 'en-US' });

test('Work asks for one knowledge base before analysis, then continues the exact question once', async ({ page, baseURL }) => {
    test.setTimeout(180_000);
    const origin = new URL(baseURL!).origin;
    const headers = { Origin: origin };
    const auth = await page.request.post('/api/auth/sign-in/anonymous', { headers, data: {} });
    expect(auth.ok(), 'fresh anonymous sign in').toBeTruthy();
    const bootstrap = await page.request.post('/api/auth/anonymous/bootstrap', { headers, data: {} });
    expect(bootstrap.ok(), 'new anonymous organization').toBeTruthy();
    const { organizationSlug } = await bootstrap.json();
    expect(organizationSlug).toBeTruthy();

    const action = async <T>(actionId: string, input: Record<string, unknown>, confirmationToken?: string): Promise<T> => {
        const result = await page.request.post('/api/actions/execute', { headers, data: { actionId, input, confirmationToken } });
        const body = await result.json();
        expect(body.ok, actionId + ' ' + body.message).toBe(true);
        return body.data;
    };
    const directory = await mkdtemp(path.join(os.tmpdir(), 'dory-work-choice-'));
    const file = path.join(directory, 'orders.sqlite');
    const bases: { id: string; name: string }[] = [];
    let connectionId: string | undefined;
    try {
        const db = new Database(file);
        db.exec('CREATE TABLE orders(paid_amount INTEGER,refund_amount INTEGER); INSERT INTO orders VALUES(100,20),(80,0)');
        db.close();
        const created = await action<{ connection: { id: string } }>('connection.create', {
            payload: { connection: { name: 'Orders ' + randomUUID().slice(0, 8), type: 'sqlite', engine: 'sqlite', database: 'main', path: file } },
        });
        connectionId = created.connection.id;
        for (const name of ['Finance', 'Operations']) {
            const model = await action<{ id: string }>('knowledge.create', { name, connectionIds: [connectionId] });
            bases.push({ id: model.id, name });
        }
        const question = 'What was total revenue last month?';
        const answer = 'Received the selected definition.';
        const requests: {
            chatId: string;
            requestMessageId: string;
            analysisScope: { knowledgeMode: string; knowledgeModelId?: string; knowledgeModelIds?: string[] };
            messages: { id: string; parts: { text: string }[] }[];
        }[] = [];
        await page.route('**/api/ai/availability?purpose=work', route => route.fulfill({ json: { status: 'ready', canManage: true } }));
        await page.route('**/api/data-agent?view=ai-models', route =>
            route.fulfill({ json: { organizationId: organizationSlug, userId: 'isolated', defaultModelLabel: 'Offline test', aiModelOptions: [] } }),
        );
        await page.route('**/api/chat', async route => {
            const body = route.request().postDataJSON();
            requests.push(body);
            if (requests.length === 1) {
                // The real preflight runs before model validation. A deliberately invalid
                // provider ID prevents generation even if the preflight regresses.
                const response = await route.fetch({ postData: { ...body, workModelConfigId: '' } });
                return route.fulfill({ response });
            }
            const events = [
                { type: 'text-start', id: 'answer' },
                { type: 'text-delta', id: 'answer', delta: answer },
                { type: 'text-end', id: 'answer' },
            ];
            return route.fulfill({ contentType: 'text/event-stream', body: events.map(event => 'data: ' + JSON.stringify(event) + '\n\n').join('') + 'data: [DONE]\n\n' });
        });
        await page.goto('/' + organizationSlug + '/work', { waitUntil: 'domcontentloaded' });
        const album = page.getByTestId('release-album');
        await page.addLocatorHandler(album, async () => album.getByRole('button', { name: 'Close', exact: true }).click());
        const composer = page.getByTestId('agent-composer');
        const textbox = composer.getByRole('textbox');
        await expect(textbox).toBeVisible({ timeout: 45_000 });
        await textbox.fill(question);
        const [preflight] = await Promise.all([
            page.waitForResponse(response => response.url().endsWith('/api/chat') && response.request().method() === 'POST', { timeout: 45_000 }),
            composer.getByRole('button', { name: 'Send', exact: true }).click(),
        ]);
        expect(preflight.status()).toBe(409);
        const first = requests[0]!;
        expect(first.analysisScope.knowledgeMode).toBe('auto');
        expect(first.messages).toMatchObject([{ id: first.requestMessageId, parts: [{ text: question }] }]);
        const required = await preflight.json();
        expect(required).toEqual({ error: 'CHAT_KNOWLEDGE_REQUIRED', messageId: first.requestMessageId, choices: expect.arrayContaining(bases) });
        const dialog = page.getByRole('dialog', { name: 'Which knowledge base should define this metric?' });
        for (const { name } of bases) await expect(dialog.getByRole('button', { name, exact: true })).toBeVisible();
        expect(requests).toHaveLength(1);
        await dialog.getByRole('button', { name: 'Operations', exact: true }).click();
        await expect(dialog).toBeHidden();
        await expect(page.getByText(answer, { exact: true })).toBeVisible();
        expect(requests).toHaveLength(2);
        const selected = bases[1]!.id;
        expect(requests[1]).toEqual({ ...first, analysisScope: { ...first.analysisScope, knowledgeMode: 'manual', knowledgeModelId: selected, knowledgeModelIds: [selected] } });
        await expect(page.getByText(question, { exact: true })).toHaveCount(1);
        await expect.poll(() => new URL(page.url()).searchParams.get('knowledge')).toBe(selected);
    } finally {
        try {
            for (const base of bases) await action('knowledge.delete', { knowledgeModelId: base.id }, 'knowledge.delete');
            if (connectionId) await action('connection.delete', { id: connectionId }, 'connection.delete');
        } finally {
            await rm(directory, { recursive: true, force: true });
        }
    }
});
