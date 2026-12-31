import type { Candidate } from '@dory/shared/types/knowledge-candidate';
import { expect, test, type Page } from '@playwright/test';

test.use({ storageState: { cookies: [], origins: [] }, locale: 'en-US' });
test.describe.configure({ timeout: 120000 });

async function setup(page: Page, baseURL: string, noSources = false) {
    await page.setViewportSize({ width: 1440, height: 930 });
    const headers = { Origin: new URL(baseURL).origin };
    const auth = await page.request.post('/api/auth/sign-in/anonymous', { headers, data: {} });
    expect(auth.ok()).toBe(true);
    const bootstrap = await page.request.post('/api/auth/anonymous/bootstrap', { headers, data: {} });
    const { organizationSlug } = await bootstrap.json();
    expect(organizationSlug).toBeTruthy();
    const session = {
        id: 'saved',
        title: 'Rankings',
        type: 'global',
        connectionId: null,
        scope: noSources ? { connectionMode: 'none', connectionIds: [], knowledgeMode: 'none' } : { connectionMode: 'manual', connectionIds: ['source'], knowledgeMode: 'auto' },
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
    };
    const messages = [
        { id: 'q1', role: 'user', parts: [{ type: 'text', text: 'Deduplicate stories.' }] },
        { id: 'early', role: 'assistant', parts: [{ type: 'text', text: 'There was one article.' }] },
        { id: 'q2', role: 'user', parts: [{ type: 'text', text: 'How about today?' }] },
        { id: 'late', role: 'assistant', parts: [{ type: 'text', text: 'Two articles.' }] },
    ];
    const item: Candidate = {
        id: 'insight',
        revision: 1,
        text: 'Count distinct stories by story_id.',
        kind: 'business',
        status: 'pending',
        origin: 'chat',
        scope: 'unassigned',
        muted: false,
        knowledgeModelId: null,
        sourceModelId: null,
        createdAt: new Date().toISOString(),
        connectionId: 'source',
        impact: 'result',
        target: { connectionId: 'source', database: 'main', table: 'rankings', schema: null },
        sourceKeys: ['work:early'],
    };
    const album = page.getByTestId('release-album');
    await page.addLocatorHandler(album, async () => album.getByRole('button', { name: 'Close', exact: true }).click());
    await page.route('**/api/data-agent', route =>
        route.fulfill({ json: { connections: [{ id: 'source', name: 'Hacker News', type: 'sqlite', defaultDatabase: 'main' }], models: [], sessions: [session] } }),
    );
    await page.route('**/api/work-documents**', route => route.fulfill({ json: { documents: [] } }));
    await page.route('**/api/chat/session/*', route => route.fulfill({ json: { code: 0, data: { session, messages } } }));
    await page.route('**/api/chat/turns', route => route.fulfill({ json: { turn: null } }));
    await page.route('**/api/chat/work-writes', route => route.fulfill({ json: { mode: 'read', saved: true, writable: false, allowFull: false, batches: [], actions: [] } }));
    await page.route('**/api/actions/execute', async route => {
        const { actionId, input } = route.request().postDataJSON();
        const respond = (data: unknown) => route.fulfill({ json: { ok: true, data } });
        if (actionId === 'knowledge.listCandidates') {
            if (noSources) expect(input.preferences).toBe(true);
            if (input.preferences) return respond(item.kind === 'preference' && ['applied', 'pending'].includes(item.status) ? [item] : []);
            expect(input.sourceKeys).toContain('work:early');
            return respond(item.status === 'pending' ? [item] : []);
        }
        if (actionId === 'knowledge.list') return respond({ models: [{ id: 'analysis', name: 'Analysis' }] });
        if (actionId === 'knowledge.updateCandidate') {
            expect(input.id).toBe(item.id);
            expect(input.expectedRevision).toBe(item.revision);
            if (input.action === 'edit') item.text = input.text;
            else if (input.action === 'ignore' || input.action === 'remove') item.status = 'ignored';
            else if (input.action === 'associate') {
                expect(input.knowledgeModelId).toBe('analysis');
                item.knowledgeModelId = input.knowledgeModelId;
                item.scope = 'model';
            } else if (input.action === 'apply') item.status = 'applied';
            else throw Error(input.action);
            ++item.revision;
            return respond(item);
        }
        return route.fallback();
    });
    return { url: '/' + organizationSlug + '/work?chat=saved', organizationSlug, item, messages };
}

test('an earlier Work reply keeps its private insight after refresh and allows editing, linking and ignoring', async ({ page, baseURL }) => {
    const { url, item } = await setup(page, baseURL!);
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    const card = page.locator('[data-work-message="early"]').getByTestId('candidate');
    await expect(card).toContainText(item.text, { timeout: 40000 });
    await expect(page.getByTestId('candidate')).toHaveCount(1);
    await card.getByRole('button', { name: 'Edit' }).click();
    await card.getByRole('textbox').fill('Count each story once.');
    await card.getByRole('button', { name: 'Save' }).click();
    await expect(card).toContainText('Count each story once.');
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(card).toContainText('Count each story once.');
    await card.getByRole('button', { name: 'Link knowledge base' }).click();
    await card.getByRole('combobox').click();
    await page.getByRole('option', { name: 'Analysis' }).click();
    await card.getByRole('button', { name: 'Link knowledge base' }).click();
    await expect(card).not.toContainText('Needs a knowledge base');
    await card.getByRole('button', { name: 'Ignore' }).click();
    await expect(card).toHaveCount(0);
    expect(item.status).toBe('ignored');
});

test('a paused Work query resumes once using the stored insight without copying it into chat', async ({ page, baseURL }) => {
    const { url, organizationSlug, item, messages } = await setup(page, baseURL!);
    const decision = { workId: 'work-id', analysisId: 'analysis-id', knowledgeModelId: null };
    Object.assign(messages.at(-1)!, {
        parts: [{ type: 'text', text: 'A past insight could affect this query. Choose whether to use it for this analysis.' }],
        metadata: { agentRunId: decision.workId, requestId: decision.analysisId, candidateReview: { knowledgeModelId: null, waiting: true } },
    });
    item.scope = 'object';
    item.kind = 'object';
    item.sourceKeys = ['work:other'];
    const calls: unknown[] = [];
    await page.route('**/api/ai/availability?purpose=work', route => route.fulfill({ json: { status: 'ready', canManage: true } }));
    await page.route('**/api/data-agent?view=ai-models', route =>
        route.fulfill({ json: { organizationId: organizationSlug, userId: 'isolated', defaultModelLabel: 'Offline test', aiModelOptions: [] } }),
    );
    await page.route('**/api/actions/execute', route => {
        const { actionId, input } = route.request().postDataJSON();
        if (actionId !== 'knowledge.getCandidateDecision') return route.fallback();
        expect(input).toEqual(decision);
        return route.fulfill({ json: { ok: true, data: { ...decision, candidate: item, choice: 'pending' } } });
    });
    await page.route('**/api/chat', route => {
        calls.push(route.request().postDataJSON());
        const events = [
            { type: 'text-start', id: 'answer' },
            { type: 'text-delta', id: 'answer', delta: 'Resumed with your choice.' },
            { type: 'text-end', id: 'answer' },
        ];
        return route.fulfill({ contentType: 'text/event-stream', body: events.map(event => 'data: ' + JSON.stringify(event) + '\n\n').join('') + 'data: [DONE]\n\n' });
    });
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    const review = page.getByTestId('candidate-review');
    await expect(review).toContainText(item.text, { timeout: 40000 });
    await expect(review.getByRole('button', { name: 'Skip this time' })).toBeEnabled();
    await expect(review.getByRole('button', { name: 'Stop reminding me' })).toBeEnabled();
    const status = page.getByTestId('work-header').getByRole('status');
    await expect(status).toContainText('Needs input');
    await expect(page.locator('[data-work-message="late"]').getByRole('button', { name: 'Create report from answer' })).toHaveCount(0);
    expect(calls).toHaveLength(0);
    await review.getByRole('button', { name: 'Use this time' }).click();
    await expect(page.getByText('Resumed with your choice.', { exact: true })).toBeVisible();
    await expect(review).toHaveCount(0);
    await expect(status).not.toContainText('Needs input');
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ candidateChoice: { responseId: 'late', id: item.id, expectedRevision: 1, choice: 'use' }, writeChoice: { mode: 'read' }, documentId: null });
    expect(JSON.stringify(calls)).not.toContain(item.text);
});

test('adding an insight to a different knowledge base previews changes and keeps edits on version conflict', async ({ page, baseURL }) => {
    const { url, item } = await setup(page, baseURL!);
    item.scope = 'model';
    item.sourceModelId = item.knowledgeModelId = 'news';
    const targets = ['News', 'Analysis'].map(name => ({ id: name.toLowerCase(), name, sharedEntry: false, documents: [{ id: name, fileName: name + '.md', path: name + '.md' }] }));
    let revision = 7;
    const saves: string[] = [];
    await page.route('**/api/actions/execute', route => {
        const { actionId, input } = route.request().postDataJSON();
        const respond = (data: unknown) => route.fulfill({ json: { ok: true, data } });
        if (actionId === 'knowledge.candidateTargets') return respond(targets);
        if (actionId === 'knowledge.previewCandidateMerge') {
            const target = targets.find(t => t.id === input.knowledgeModelId)!;
            expect(input.sourceId).toBe(target.name);
            return respond({
                previousText: '# ' + target.name + '\n\nRankings are recorded every hour.' + (revision === 8 ? ' Use UTC.' : ''),
                contentText: '# ' + target.name + '\n\nRankings are recorded every hour.' + (revision === 8 ? ' Use UTC.' : '') + '\n' + item.text,
                expectedRevision: revision,
                token: 'preview-' + revision,
                conflict: revision === 8,
                manual: false,
                sharedEntry: false,
            });
        }
        if (actionId === 'knowledge.confirmCandidateMerge') {
            expect(input).toMatchObject({
                id: item.id,
                revision: 1,
                knowledgeModelId: 'analysis',
                sourceId: 'Analysis',
                fileName: 'Analysis.md',
                expectedRevision: revision,
                token: 'preview-' + revision,
            });
            saves.push(input.contentText);
            if (revision++ === 7) return route.fulfill({ status: 409, json: { ok: false, message: 'Document changed' } });
            item.status = 'documented';
            return respond({ knowledgeModelId: 'analysis', sourceId: 'Analysis', revision });
        }
        return route.fallback();
    });
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: 'Add to document' }).click();
    const modal = page.getByRole('dialog', { name: 'Add to document' });
    const draft = modal.getByRole('textbox', { name: 'Edited Markdown' });
    await expect(draft).toHaveValue(/^# News/);
    await modal.getByRole('combobox', { name: 'Target knowledge base' }).click();
    await page.getByRole('option', { name: 'Analysis' }).click();
    await expect(draft).toHaveValue(/^# Analysis/);
    await expect(page.getByRole('listbox')).toHaveCount(0);
    await draft.fill('My edit');
    expect(saves).toEqual([]);
    const save = modal.getByRole('button', { name: 'Confirm and save' });
    await save.click();
    await expect(save).toBeDisabled();
    await expect(draft).toHaveValue('My edit');
    await modal.getByRole('button', { name: 'Refresh comparison' }).click();
    await expect(draft).toHaveValue(/Use UTC/);
    await expect(modal.getByRole('alert')).toContainText('conflict');
    await modal.getByText('Previous draft').click();
    await expect(modal.getByText('My edit', { exact: true })).toBeVisible();
    await draft.fill('Updated edit');
    await save.click();
    await expect(modal).toBeHidden();
    await expect(page.getByTestId('candidate')).toHaveCount(0);
    expect(saves).toEqual(['My edit', 'Updated edit']);
});

test('preferences require confirmation in Work without sources and can be edited or removed in personal settings', async ({ page, baseURL }) => {
    const { url, organizationSlug, item } = await setup(page, baseURL!, true);
    item.kind = 'preference';
    item.scope = 'personal';
    item.connectionId = null;
    item.target = null;
    item.preferenceKey = 'timeRange';
    item.text = 'Use the last seven days by default.';
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    const card = page.getByTestId('candidate');
    await expect(card).toContainText(item.text, { timeout: 40000 });
    await expect(card.getByRole('button', { name: 'Add to document' })).toHaveCount(0);
    expect(item.status).toBe('pending');
    await card.getByRole('button', { name: 'Save preference' }).click();
    await expect(card).toHaveCount(0);
    expect(item.status).toBe('applied');
    await page.goto('/' + organizationSlug + '/settings/agent-preferences', { waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('link', { name: 'Agent preferences' })).toHaveAttribute('aria-current', 'page');
    await expect(card).toContainText(item.text);
    await card.getByRole('button', { name: 'Edit' }).click();
    await card.getByRole('textbox').fill('Default to the last thirty days.');
    await card.getByRole('button', { name: 'Save' }).click();
    await expect(card).toContainText('Default to the last thirty days.');
    await card.getByRole('button', { name: 'Delete' }).click();
    await expect(page.getByText('No saved preferences yet.')).toBeVisible();
    expect(item.status).toBe('ignored');
});

test('a hint does not pause analysis and read-only members can copy it without a publish option', async ({ page, baseURL, context }) => {
    const { url, item, messages } = await setup(page, baseURL!);
    item.impact = 'hint';
    item.kind = 'object';
    item.scope = 'object';
    item.sourceKeys = ['work:other'];
    item.text = 'Rankings are recorded every hour.';
    Object.assign(messages.at(-1)!, { metadata: { agentRunId: 'work-id', requestId: 'question-id', candidateReview: { knowledgeModelId: null, waiting: false } } });
    const access = await (await page.request.get('/api/organization/access')).json();
    access.data.access.permissions.knowledge.write = false;
    await page.route('**/api/organization/access**', route => route.fulfill({ json: access }));
    await page.route('**/api/actions/execute', route => {
        const { actionId, input } = route.request().postDataJSON();
        if (actionId !== 'knowledge.getCandidateDecision') return route.fallback();
        return route.fulfill({ json: { ok: true, data: { ...input, candidate: item, choice: 'pending' } } });
    });
    await context.addInitScript(() => {
        let copied = '';
        Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (text: string) => (copied = text), readText: async () => copied } });
    });
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    const card = page.locator('[data-work-message="late"]').getByTestId('candidate');
    await expect(card).toContainText(item.text, { timeout: 40000 });
    await expect(card.getByRole('button', { name: 'Add to document' })).toHaveCount(0);
    await expect(page.getByTestId('candidate-review')).toHaveCount(0);
    await card.getByRole('button', { name: 'Copy text' }).click();
    await expect(card.getByRole('button', { name: 'Copied' })).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toEqual(item.text);
});
