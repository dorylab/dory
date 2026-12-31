import { randomUUID } from 'node:crypto';
import { expect, test, type Locator } from '@playwright/test';

import { openDataSources } from './helpers/navigation';

async function replaceSql(dialog: Locator, sql: string) {
    const editor = dialog.getByRole('textbox', { name: /^SQL\b/ });
    await editor.press('Home');
    await editor.press('Shift+End');
    await dialog.page().keyboard.insertText(sql);
}

test('authors Markdown, edits the guide in place and opens verified SQL in a fresh workspace tab', async ({ page, request }) => {
    test.setTimeout(180_000);
    page.setDefaultTimeout(20_000);
    await page.goto('/');
    await openDataSources(page);
    const organization = new URL(page.url()).pathname.split('/')[1];
    async function action<T>(actionId: string, input: Record<string, unknown>, confirmationToken?: string): Promise<T> {
        const response = await request.post('/api/actions/execute', { data: { actionId, input, confirmationToken } });
        const body = await response.json();
        expect(body.ok, actionId + ' ' + body.message).toBe(true);
        return body.data;
    }
    const { connections } = await action<{ connections: { connection: { id: string }; identities: { enabled?: boolean }[] }[] }>('connection.list', {});
    const connectionId = connections.find(item => item.identities.some(identity => identity.enabled !== false))!.connection.id;
    const id = randomUUID();
    const { id: knowledgeModelId, organizationId } = await action<{ id: string; organizationId: string }>('knowledge.create', {
        name: 'Docs ' + id,
        connectionIds: [connectionId],
    });
    const secondBaseName = 'Reference ' + id;
    const secondBase = await action<{ id: string }>('knowledge.create', { name: secondBaseName, connectionIds: [connectionId] });
    const scope = { knowledgeModelId };
    const tabsCreated: string[] = [];
    const sql = 'SELECT 17 AS knowledge_document_test /* ' + id + ' */';
    let savedQueryId: string | undefined;
    const title = 'Trusted SQL ' + id;
    const question = 'How many records?';
    const detailUrl = '/' + organization + '/knowledge/' + knowledgeModelId;

    const access = Promise.withResolvers<void>();
    await page.route('**/api/actions/execute', async route => {
        if (route.request().postDataJSON()?.actionId === 'ai.savedQueryMetadata') return route.fulfill({ json: { ok: true, data: { description: 'Test query' } } });
        if (route.request().postDataJSON()?.actionId === 'knowledge.listDirectory') await access.promise;
        await route.fallback();
    });
    try {
        await action('knowledge.update', { ...scope, businessContextMd: '# Original guide' });
        await action('knowledge.createVerifiedQuery', { ...scope, sourceConnectionId: connectionId, title, question, sql, sourceType: 'workspace' });
        const existing = await action<{ tabId: string }>('tab.create', { connectionId, content: 'SELECT 42', tabName: 'Existing ' + id });
        tabsCreated.push(existing.tabId);
        await page.goto(detailUrl + '?tab=overview');
        await expect(page.getByRole('navigation', { name: 'Directory' })).toBeVisible();
        await page.getByRole('navigation', { name: 'Directory' }).getByRole('button', { name: 'User guide' }).click();
        const dialog = page.getByRole('dialog');
        const guide = page.getByRole('region', { name: 'User guide' });
        await expect(guide.getByRole('heading', { name: 'Original guide' })).toBeVisible();
        access.resolve();
        await guide.getByRole('button', { name: 'Edit', exact: true }).click();
        await guide.getByLabel('Markdown content').fill('# Updated guide');
        await guide.getByRole('button', { name: 'Save', exact: true }).click();
        await expect(guide.getByRole('heading', { name: 'Updated guide' })).toBeVisible();
        expect((await action<{ businessContextMd: string }>('knowledge.get', scope)).businessContextMd).toBe('# Updated guide');

        await page.getByRole('button', { name: 'Knowledge base actions for Docs ' + id, exact: true }).click();
        await page.getByRole('menuitem', { name: 'New document' }).click();
        await dialog.getByLabel('Document title').fill('Reporting rules');
        await dialog.getByLabel('Markdown content').fill('# Reporting timezone');
        await dialog.getByRole('button', { name: 'Save', exact: true }).click();
        await expect(dialog).toBeHidden();
        await page.getByRole('button', { name: 'Edit Reporting rules.md' }).click();
        const preview = page.getByRole('region', { name: 'Reporting rules.md' });
        await preview.getByLabel('Markdown content').fill('# Use UTC');
        await preview.getByRole('button', { name: 'Save', exact: true }).click();
        await expect(preview.getByRole('heading', { name: 'Use UTC' })).toBeVisible();
        await page.getByRole('navigation', { name: 'Directory' }).getByRole('button', { name: 'Verified Queries', exact: true }).click();
        const filter = page.getByRole('searchbox', { name: 'Search by title or description' });
        await filter.fill('missing');
        await expect(page.getByText('No matching queries.')).toBeVisible();
        await filter.fill(title);
        await page.getByRole('main').getByRole('table').getByRole('button', { name: title, exact: true }).click();
        await expect(page.locator('pre code')).toHaveText(sql);
        const created = page.waitForResponse(response => response.url().endsWith('/api/actions/execute') && response.request().postDataJSON()?.actionId === 'tab.create');
        const executions: string[] = [];
        page.on('request', req => {
            if (
                req.method() === 'POST' &&
                (req.url().endsWith('/api/sql-console/query/stream') || (req.url().endsWith('/api/actions/execute') && req.postDataJSON()?.actionId === 'query.execute'))
            )
                executions.push(req.url());
        });
        await page.getByRole('button', { name: 'Open in workspace' }).click();
        const createdTab = await created;
        tabsCreated.push((await createdTab.json()).data.tabId);
        expect(createdTab.request().postDataJSON().organizationId).toBe(organizationId);
        await expect(page).toHaveURL(new RegExp(connectionId + '/sql-console'), { timeout: 90_000 });
        await expect(page.getByRole('tab', { name: title })).toHaveAttribute('aria-selected', 'true', { timeout: 60000 });
        const tabs = await action<Array<{ tabId: string; content: string }>>('tab.list', { connectionId });
        expect(tabs.find(tab => tab.tabId === tabsCreated[1])?.content).toBe(sql);
        expect(tabs.find(tab => tab.tabId === existing.tabId)?.content).toBe('SELECT 42');
        await expect(page.getByTestId('run-query')).toBeEnabled();
        expect(executions).toEqual([]);
        const execution = page.waitForResponse(response => response.url().endsWith('/api/sql-console/query/stream'));
        await page.getByTestId('run-query').click();
        const result = await execution;
        expect(result.request().postDataJSON().input).toMatchObject({ connectionId, tabId: tabsCreated[1], sql });
        await expect(page.getByRole('gridcell', { name: 'knowledge_document_test' })).toBeVisible();
        await expect(page.getByRole('row', { name: '17', exact: true })).toBeVisible();
        await page.getByRole('button', { name: 'Save Query', exact: true }).click();
        const saveDialog = page.getByRole('dialog', { name: 'Save Query' });
        const savedTitle = 'Saved from workspace ' + id;
        await saveDialog.getByPlaceholder('Leave blank to name automatically').fill(savedTitle);
        const addToKnowledge = saveDialog.getByRole('checkbox', { name: 'Add to knowledge base', exact: true });
        await expect(addToKnowledge).not.toBeChecked();
        await addToKnowledge.check();
        await expect(saveDialog.getByRole('textbox', { name: 'Description', exact: true })).toHaveValue('Test query');
        await expect(saveDialog.getByText('Use when', { exact: true })).toHaveCount(0);
        const knowledgeBases = saveDialog.getByRole('group', { name: 'Knowledge bases', exact: true });
        await expect(knowledgeBases.getByRole('checkbox', { name: 'Docs ' + id, exact: true })).not.toBeChecked();
        await expect(saveDialog.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
        await knowledgeBases.getByRole('checkbox', { name: 'Docs ' + id, exact: true }).check();
        await knowledgeBases.getByRole('checkbox', { name: secondBaseName, exact: true }).check();
        const savedResponse = page.waitForResponse(
            response => response.url().endsWith('/api/actions/execute') && response.request().postDataJSON()?.actionId === 'knowledge.saveQuery',
        );
        await saveDialog.getByRole('button', { name: 'Save', exact: true }).click();
        savedQueryId = (await (await savedResponse).json()).data.id;
        await expect(saveDialog).toBeHidden();
        expect((await action<{ savedQuery: { id: string; sqlText: string } }>('savedQuery.get', { id: savedQueryId, connectionId })).savedQuery.sqlText).toBe(sql);
        for (const modelId of [knowledgeModelId, secondBase.id]) {
            const membership = await action<{ savedQueryId: string }>('knowledge.getVerifiedQuery', { knowledgeModelId: modelId, id: savedQueryId });
            expect(membership.savedQueryId).toBe(savedQueryId);
        }
        await page.goto(detailUrl + '?tab=queries');
        await page.getByRole('navigation', { name: 'Directory' }).getByRole('button', { name: savedTitle, exact: true }).click();
        await expect(page.locator('pre')).toHaveText(sql);
    } finally {
        access.resolve();
        if (savedQueryId) await action('savedQuery.delete', { connectionId, id: savedQueryId });
        for (const tabId of tabsCreated) await action('tab.delete', { connectionId, tabId });
        await action('knowledge.delete', scope, 'knowledge.delete');
        await action('knowledge.delete', { knowledgeModelId: secondBase.id }, 'knowledge.delete');
    }
});

test('shared rules and optional document templates', async ({ page, request }) => {
    await page.goto('/');
    await openDataSources(page);
    const org = new URL(page.url()).pathname.split('/')[1];
    async function action(actionId: string, input: Record<string, unknown>, confirmationToken?: string) {
        const response = await request.post('/api/actions/execute', { data: { actionId, input, confirmationToken } });
        const body = await response.json();
        expect(body.ok, body.message).toBe(true);
        return body.data;
    }
    const { connections } = await action('connection.list', {});
    const model = await action('knowledge.create', { name: 'Rules ' + randomUUID(), connectionIds: [connections[0].connection.id] });
    const scope = { knowledgeModelId: model.id };
    const url = '/' + org + '/knowledge/' + model.id;
    try {
        await page.goto(url);
        await page.getByRole('button', { name: 'Actions for RULES.md' }).click();
        await expect(page.getByRole('menuitem')).toHaveText(['Edit']);
        await page.getByRole('menuitem', { name: 'Edit' }).click();
        const editor = page.getByRole('region', { name: 'RULES.md' });
        await expect(editor.getByText('Applies to the entire knowledge base')).toBeVisible();
        await expect(editor.getByRole('combobox')).toHaveCount(0);
        await expect(editor.getByLabel('Markdown content')).toHaveValue(/已验证查询/);
        await page.goto(url);
        const search = page.getByRole('searchbox', { name: 'Search knowledge bases, files, tables or queries' });
        for (const term of ['rules.md', 'Analysis rules']) {
            await search.fill(term);
            await expect(
                page
                    .getByRole('navigation', { name: 'Directory' })
                    .getByRole('button', { name: /RULES\.md/ })
                    .first(),
            ).toBeVisible();
        }
        await search.fill('');
        const create = async () => {
            await page.getByRole('button', { name: 'Knowledge base actions for ' + model.name, exact: true }).click();
            await page.getByRole('menuitem', { name: 'New document' }).click();
        };
        await create();
        const dialog = page.getByRole('dialog', { name: 'New document' });
        await expect(dialog.locator(':focus')).toHaveCount(1);
        const template = dialog.getByRole('combobox', { name: 'Template' });
        const select = async (name: string) => {
            await template.click();
            await page.getByRole('option', { name, exact: true }).click();
        };
        await expect(template).toHaveText('Blank document');
        await select('Metric notes');
        await expect(dialog.getByLabel('Markdown content')).toHaveValue(/Calculation/);
        await dialog.getByLabel('Document title').fill('My draft');
        await select('Business glossary');
        const replace = page.getByRole('alertdialog');
        await expect(replace.getByRole('button', { name: 'Cancel' })).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(replace).toBeHidden();
        await expect(dialog.locator(':focus')).toHaveCount(1);
        await expect(dialog.getByLabel('Document title')).toHaveValue('My draft');
        await expect(dialog.getByLabel('Markdown content')).toHaveValue(/Calculation/);
        await select('Business glossary');
        await replace.getByRole('button', { name: 'Cancel' }).click();
        await expect(dialog.getByLabel('Document title')).toHaveValue('My draft');
        await select('Business glossary');
        await replace.getByRole('button', { name: 'Replace', exact: true }).click();
        await expect(dialog.getByLabel('Markdown content')).toHaveValue(/Aliases/);
        await dialog.getByRole('button', { name: 'Cancel' }).click();
        expect((await action('knowledge.listKnowledgeSources', scope)).sources).toHaveLength(1);
        await create();
        await select('Knowledge base overview');
        await dialog.getByLabel('Document title').fill('RULES.md');
        await dialog.getByRole('button', { name: 'Save' }).click();
        await expect(page.getByText(/already exists in this folder/)).toBeVisible();
        await expect(dialog.getByLabel('Markdown content')).toHaveValue(/Data sources/);
        await dialog.getByLabel('Document title').fill('README.md');
        await dialog.getByRole('button', { name: 'Save' }).click();
        await expect(dialog).toBeHidden();
        const sources = (await action('knowledge.listKnowledgeSources', scope)).sources;
        expect(sources).toHaveLength(2);
        expect(sources).toContainEqual(expect.objectContaining({ fileName: 'README.md', folderId: null, systemRole: null }));
    } finally {
        await action('knowledge.delete', scope, 'knowledge.delete');
    }
});

test('switches knowledge bases, protects edits and resolves global search results by path', async ({ page, request }) => {
    await page.goto('/');
    await openDataSources(page);
    const org = new URL(page.url()).pathname.split('/')[1];
    const action = async (actionId: string, input: Record<string, unknown>, confirmationToken?: string) => {
        const response = await request.post('/api/actions/execute', { data: { actionId, input, confirmationToken } });
        const body = await response.json();
        expect(body.ok, body.message).toBe(true);
        return body.data;
    };
    const { connections } = await action('connection.list', {});
    const connection = connections[0].connection.id;
    const term = 'navigation-' + randomUUID();
    const models: { id: string; name: string }[] = [];
    try {
        for (const suffix of ['A', 'B']) {
            const model = await action('knowledge.create', { name: term + suffix, connectionIds: [connection] });
            models.push(model);
            await action('knowledge.createKnowledgeSource', { knowledgeModelId: model.id, fileName: term + '.md', contentText: '# ' + model.name });
        }
        const [a, b] = models;
        const query = await action('knowledge.createVerifiedQuery', {
            knowledgeModelId: b!.id,
            sourceConnectionId: connection,
            title: term + ' query',
            question: 'Which orders?',
            sql: 'SELECT 1',
            sourceType: 'workspace',
        });
        await page.goto('/' + org + '/knowledge/' + a!.id);
        const tree = page.getByRole('navigation', { name: 'Directory' });
        await page.getByRole('button', { name: 'New knowledge base', exact: true }).click();
        await expect(page.getByRole('dialog', { name: 'New knowledge base' })).toBeVisible();
        await page.keyboard.press('Escape');
        await tree.getByRole('button', { name: 'Expand ' + b!.name, exact: true }).click();
        const otherModel = tree.getByRole('button', { name: b!.name, exact: true }).locator('xpath=ancestor::li[1]');
        await expect(otherModel.getByRole('button', { name: 'RULES.md', exact: true })).toBeVisible();
        const entries = otherModel.locator(':scope > ul > li');
        await expect(entries.nth(0)).toContainText('Data dictionary');
        await expect(otherModel.getByRole('button', { name: 'Memory', exact: true })).toHaveCount(0);
        await expect(entries.nth(1)).toContainText('Verified Queries');
        await expect(page).toHaveURL(new RegExp(a!.id));
        await tree.getByRole('button', { name: 'Collapse ' + b!.name, exact: true }).click();
        await page.getByRole('button', { name: 'Actions for RULES.md' }).click();
        await page.getByRole('menuitem', { name: 'Edit', exact: true }).click();
        await page.getByLabel('Markdown content').fill('unsaved');
        await tree.getByRole('button', { name: b!.name, exact: true }).click();
        await page.getByRole('button', { name: 'Keep editing' }).click();
        await expect(page.getByLabel('Markdown content')).toHaveValue('unsaved');
        await tree.getByRole('button', { name: 'Knowledge base actions for ' + b!.name }).click();
        await page.getByRole('menuitem', { name: 'Settings', exact: true }).click();
        await page.getByRole('button', { name: 'Discard changes' }).click();
        await expect(page.getByRole('dialog').getByRole('textbox').first()).toHaveValue(b!.name);
        await page.keyboard.press('Escape');
        await expect(page).toHaveURL(new RegExp(b!.id));
        await page.goto('/' + org + '/knowledge');
        await expect(page).toHaveURL(new RegExp(b!.id));
        const search = page.getByRole('searchbox', { name: 'Search knowledge bases, files, tables or queries' });
        await search.fill(term + '.md');
        const files = tree.getByRole('button').filter({ hasText: term + '.md' });
        await expect(files).toHaveCount(2);
        await files.filter({ hasText: a!.name }).click();
        await expect(page.getByRole('heading', { name: a!.name, exact: true })).toBeVisible();
        await search.fill(term + ' query');
        await tree.getByRole('button').filter({ hasText: b!.name }).click();
        await expect(page).toHaveURL(new RegExp('query=' + query.id));
        await expect(page.locator('pre')).toHaveText('SELECT 1');
        await page.reload();
        await expect(page.getByRole('heading', { name: term + ' query', exact: true })).toBeVisible();
        await expect(page.getByText('Which orders?', { exact: true })).toBeVisible();
        const firstPage = await action('knowledge.searchDirectory', { query: term, limit: 1 });
        const secondPage = await action('knowledge.searchDirectory', { query: term, limit: 1, offset: 1 });
        expect(firstPage.total).toBe(5);
        expect(firstPage.items[0].id).not.toBe(secondPage.items[0].id);
    } finally {
        for (const model of models) await action('knowledge.delete', { knowledgeModelId: model.id }, 'knowledge.delete');
    }
});

test('creates the first knowledge base from an empty directory', async ({ page, request }) => {
    await page.goto('/');
    await openDataSources(page);
    const organization = new URL(page.url()).pathname.split('/')[1];
    const name = 'First knowledge base ' + randomUUID();
    let createdId: string | undefined;
    await page.route('**/api/actions/execute', async route => {
        const { actionId } = route.request().postDataJSON();
        if (actionId !== 'knowledge.navigation' && actionId !== 'knowledge.create') return route.fallback();
        const response = await route.fetch();
        const body = await response.json();
        if (actionId === 'knowledge.create') createdId = body.data?.id;
        else body.data.models = body.data.models.filter((model: { id: string }) => model.id === createdId);
        await route.fulfill({ response, json: body });
    });
    try {
        await page.goto('/' + organization + '/knowledge');
        await expect(page.getByRole('heading', { name: 'Give Dory context for your business' })).toBeVisible();
        await page.getByRole('button', { name: 'New knowledge base' }).click();
        const form = page.getByRole('dialog', { name: 'New knowledge base' });
        await expect(form).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(page.getByRole('button', { name: 'New knowledge base' })).toBeFocused();
        await page.getByRole('button', { name: 'Create knowledge base', exact: true }).click();
        await form.getByPlaceholder('Commerce').fill(name);
        await form.getByRole('checkbox').first().check();
        await form.getByRole('button', { name: 'Create knowledge base' }).click();
        const tree = page.getByRole('navigation', { name: 'Directory' });
        await expect(tree.getByRole('button', { name, exact: true })).toBeVisible();
        await expect(tree.getByRole('button', { name: 'RULES.md', exact: true })).toBeVisible();
        await tree.getByRole('button', { name: 'Verified Queries', exact: true }).click();
        await expect(page.getByText('Verify and save a query from the SQL workspace to see it here.')).toBeVisible();
    } finally {
        if (createdId)
            await request.post('/api/actions/execute', { data: { actionId: 'knowledge.delete', input: { knowledgeModelId: createdId }, confirmationToken: 'knowledge.delete' } });
    }
});

test('finds read-only YAML and edits a verified query without losing its source', async ({ page, request }) => {
    await page.goto('/');
    await openDataSources(page);
    const organization = new URL(page.url()).pathname.split('/')[1];
    async function action<T>(actionId: string, input: Record<string, unknown>, confirmationToken?: string): Promise<T> {
        const response = await request.post('/api/actions/execute', { data: { actionId, input, confirmationToken } });
        const result = await response.json();
        expect(result.ok, actionId + ' ' + result.message).toBe(true);
        return result.data;
    }
    const { connections } = await action<{ connections: { connection: { id: string } }[] }>('connection.list', {});
    const connectionId = connections[0]!.connection.id;
    const name = 'SQL sources ' + randomUUID();
    const nextName = name + ' shared';
    const { id } = await action<{ id: string }>('knowledge.create', { name, connectionIds: [connectionId] });
    const nextBase = await action<{ id: string }>('knowledge.create', { name: nextName, connectionIds: [connectionId] });
    const scope = { knowledgeModelId: id };
    try {
        const fileName = 'Reference-' + randomUUID() + '.yaml';
        const source = await action<{ id: string }>('knowledge.createKnowledgeSource', { ...scope, fileName, contentText: 'orders: []' });
        const query = await action<{ id: string }>('knowledge.createVerifiedQuery', {
            ...scope,
            sourceConnectionId: connectionId,
            title: 'Orders',
            question: 'How many orders?',
            sql: 'SELECT 1',
            knowledgeSourceIds: [source.id],
        });
        const path = '/' + organization + '/knowledge/' + id;
        await page.goto(path + '?tab=queries&query=' + query.id);
        await page.getByRole('button', { name: 'Edit SQL', exact: true }).click();
        const dialog = page.getByRole('dialog', { name: 'Edit SQL' });
        const currentMembership = dialog.getByRole('checkbox', { name, exact: true });
        const nextMembership = dialog.getByRole('checkbox', { name: nextName, exact: true });
        await expect(currentMembership).toBeChecked();
        await expect(nextMembership).not.toBeChecked();
        await expect(dialog.getByRole('textbox', { name: 'Description', exact: true })).toHaveValue('How many orders?');
        await nextMembership.check();
        await replaceSql(dialog, 'SELECT 2');
        await dialog.getByRole('button', { name: 'Save', exact: true }).click();
        await expect(dialog).toBeHidden();
        await expect(page.locator('#verified-query-details-' + query.id + ' pre')).toHaveText('SELECT 2');
        expect(await action('knowledge.listQuerySources', { ...scope, queryId: query.id })).toEqual(expect.arrayContaining([expect.objectContaining({ sourceId: source.id })]));
        const tree = page.getByRole('navigation', { name: 'Directory' });
        await page.getByRole('searchbox').fill(fileName);
        await tree.getByRole('button', { name: new RegExp(fileName) }).click();
        await expect(page).toHaveURL(new RegExp('source=' + source.id));
        await expect(page.getByText('orders: []', { exact: true })).toBeVisible();
        const response = await request.post('/api/actions/execute', {
            data: { actionId: 'knowledge.updateKnowledgeSource', input: { ...scope, id: source.id, contentText: 'new text' } },
        });
        expect((await response.json()).ok).toBe(false);
        expect((await action<{ contentText: string }>('knowledge.getKnowledgeSource', { ...scope, id: source.id })).contentText).toBe('orders: []');
        await page.goto(path + '?tab=queries&query=' + query.id);
        await page.getByRole('button', { name: 'Edit SQL', exact: true }).click();
        await expect(currentMembership).toBeChecked();
        await expect(nextMembership).toBeChecked();
        await currentMembership.uncheck();
        await dialog.getByRole('button', { name: 'Save', exact: true }).click();
        await expect(dialog).toBeHidden();
        await expect.poll(() => new URL(page.url()).searchParams.get('query')).toBeNull();
        const { queries } = await action<{ queries: { id: string }[] }>('knowledge.listVerifiedQueries', scope);
        expect(queries).toEqual([]);
        expect(await action('knowledge.getVerifiedQuery', { knowledgeModelId: nextBase.id, id: query.id })).toMatchObject({ savedQueryId: query.id, sql: 'SELECT 2' });
    } finally {
        await action('knowledge.delete', scope, 'knowledge.delete');
        await action('knowledge.delete', { knowledgeModelId: nextBase.id }, 'knowledge.delete');
    }
});

test('collects existing SQL into a knowledge base and edits the same query from the data source', async ({ page, request }) => {
    test.setTimeout(120000);
    page.setDefaultTimeout(15000);
    await page.goto('/');
    await openDataSources(page);
    const organization = new URL(page.url()).pathname.split('/')[1];
    async function action<T>(actionId: string, input: Record<string, unknown>, confirmationToken?: string): Promise<T> {
        const response = await request.post('/api/actions/execute', { data: { actionId, input, confirmationToken } });
        const body = await response.json();
        expect(body.ok, actionId + ' ' + body.message).toBe(true);
        return body.data;
    }
    const { connections } = await action<{ connections: { connection: { id: string } }[] }>('connection.list', {});
    const connectionId = connections[0].connection.id;
    const name = 'Shared ' + randomUUID();
    const query = await action<{ id: string }>('savedQuery.create', { connectionId, title: name, sqlText: 'SELECT 65' });
    const model = await action<{ id: string }>('knowledge.create', { name, connectionIds: [connectionId] });
    const scope = { knowledgeModelId: model.id };
    const secondName = name + ' next';
    const second = await action<{ id: string }>('knowledge.create', { name: secondName, connectionIds: [connectionId] });
    try {
        await page.goto('/' + organization + '/knowledge/' + model.id + '?tab=queries');
        await page.getByRole('button', { name: 'Add Verified Query', exact: true }).click();
        const dialog = page.getByRole('dialog');
        await dialog.getByRole('combobox', { name: 'Choose a saved query' }).click();
        await page.getByRole('option', { name, exact: true }).click();
        await dialog.getByRole('button', { name: 'Add Verified Query' }).click();
        await expect(dialog).toBeHidden();
        const membership = await action<{ id: string; savedQueryId: string }>('knowledge.getVerifiedQuery', { ...scope, id: query.id });
        expect(membership.savedQueryId).toBe(query.id);
        await page.goto('/' + organization + '/' + connectionId + '/sql-console');
        await page.getByRole('tab', { name: 'Queries', exact: true }).click();
        await page.getByRole('combobox').filter({ hasText: 'My Queries' }).click();
        await page.getByRole('option', { name: 'In knowledge bases' }).click();
        const row = page.getByRole('button', { name, exact: true });
        await row.locator('..').getByRole('button', { name: 'More actions' }).click();
        await page.getByRole('menuitem', { name: 'Edit SQL' }).click();
        await expect(dialog.getByRole('checkbox', { name, exact: true })).toBeChecked();
        await expect(dialog.getByRole('checkbox', { name: secondName, exact: true })).not.toBeChecked();
        await replaceSql(dialog, 'SELECT 66');
        await dialog.getByRole('button', { name: 'Save', exact: true }).click();
        await expect(dialog).toBeHidden();
        expect((await action<{ sql: string }>('knowledge.getVerifiedQuery', { ...scope, id: query.id })).sql).toBe('SELECT 66');
        expect((await action<{ savedQuery: { sqlText: string } }>('savedQuery.get', { connectionId, id: query.id })).savedQuery.sqlText).toBe('SELECT 66');
        await page.getByRole('combobox').filter({ hasText: 'In knowledge bases' }).click();
        await page.getByRole('option', { name: 'My Queries' }).click();
        const personalRow = page.getByRole('button', { name: new RegExp(name) });
        await expect(personalRow).toContainText('SELECT 66');
        await personalRow.locator('..').getByRole('button', { name: 'More actions' }).click();
        await page.getByRole('menuitem', { name: 'Edit SQL' }).click();
        await dialog.getByRole('textbox', { name: 'Description', exact: true }).fill('Updated during sharing');
        await replaceSql(dialog, 'SELECT 67');
        await dialog.getByRole('checkbox', { name, exact: true }).uncheck();
        await dialog.getByRole('checkbox', { name: secondName, exact: true }).check();
        await dialog.getByRole('button', { name: 'Save', exact: true }).click();
        await expect(dialog).toBeHidden();
        const { queries } = await action<{ queries: { id: string }[] }>('knowledge.listVerifiedQueries', scope);
        expect(queries).toEqual([]);
        expect(await action('knowledge.getVerifiedQuery', { knowledgeModelId: second.id, id: query.id })).toMatchObject({
            savedQueryId: query.id,
            sql: 'SELECT 67',
            description: 'Updated during sharing',
        });
    } finally {
        await action('knowledge.delete', scope, 'knowledge.delete');
        await action('knowledge.delete', { knowledgeModelId: second.id }, 'knowledge.delete');
        await action('savedQuery.delete', { connectionId, id: query.id });
    }
});
