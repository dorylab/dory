import { randomUUID } from 'node:crypto';
import { expect, test, type APIRequestContext } from '@playwright/test';

import { openDataSources } from './helpers/navigation';

function knowledgeActions(request: APIRequestContext) {
    return async function action<T>(actionId: string, input: Record<string, unknown>, confirmationToken?: string): Promise<T> {
        const response = await request.post('/api/actions/execute', { data: { actionId, input, confirmationToken } });
        const body = await response.json();
        expect(body.ok, body.message).toBe(true);
        return body.data;
    };
}

test('organizes nested Markdown and preserves navigation to moved documents', async ({ page, request }) => {
    test.setTimeout(180_000);
    page.setDefaultTimeout(20_000);
    await page.goto('/');
    await openDataSources(page);
    const slug = new URL(page.url()).pathname.split('/')[1]!;
    const action = knowledgeActions(request);
    const { connections } = await action<{ connections: { connection: { id: string } }[] }>('connection.list', {});
    const connectionId = connections[0]!.connection.id;
    const name = 'Directory ' + randomUUID().slice(0, 8);
    const { id: knowledgeModelId } = await action<{ id: string }>('knowledge.create', { name, connectionIds: [connectionId] });
    const scope = { knowledgeModelId };
    const crumb = page.getByRole('navigation', { name: 'Folder path' });
    const tree = page.getByRole('navigation', { name: 'Directory' });
    const dialog = page.getByRole('dialog');
    const card = (folder: string, count: number) => page.getByRole('button', { name: folder + ' ' + count + ' ' + (count === 1 ? 'document' : 'documents'), exact: true });
    async function newItem(label: string, folder?: string) {
        await tree.getByRole('button', { name: folder ? 'Actions for ' + folder : 'Knowledge base actions for ' + name, exact: true }).click();
        await page.getByRole('menuitem', { name: label, exact: true }).click();
    }
    async function submit() {
        await dialog.getByRole('button', { name: 'Save', exact: true }).click();
        await expect(dialog).toBeHidden();
    }
    async function menu(label: string, item: string) {
        await page.getByRole('button', { name: 'Actions for ' + label, exact: true }).click();
        await page.getByRole('menuitem', { name: item, exact: true }).click();
    }
    try {
        await page.goto('/' + slug + '/knowledge/' + knowledgeModelId);
        let parent: string | undefined;
        for (const folder of ['Operations', 'Orders', 'Refunds']) {
            await newItem('New folder', parent);
            await dialog.getByRole('textbox', { name: 'Name' }).fill(folder);
            await submit();
            await card(folder, 0).click();
            parent = folder;
        }
        await newItem('New document', 'Refunds');
        await dialog.getByLabel('Document title').fill('Policy');
        await dialog.getByLabel('Markdown content').fill('# Refund window');
        await submit();
        const [source] = (await action<{ sources: { id: string; folderId: string }[] }>('knowledge.listKnowledgeSources', scope)).sources;
        await action('knowledge.createVerifiedQuery', {
            ...scope,
            sourceConnectionId: connectionId,
            title: 'Refund SQL',
            question: 'Which orders were refunded?',
            sql: 'SELECT 1',
            knowledgeSourceIds: [source!.id],
        });
        await expect(page).toHaveURL(new RegExp('folder=' + source!.folderId));
        await page.reload();
        await expect(crumb.getByRole('button', { name: 'Refunds' })).toHaveAttribute('aria-current', 'page');
        await expect(tree.getByRole('button', { name: 'Policy.md', exact: true })).toBeVisible();
        await newItem('Import Markdown files…', 'Refunds');
        await dialog.locator('input[type=file]').setInputFiles({ name: 'Checklist.md', mimeType: 'text/markdown', buffer: Buffer.from('# Check') });
        await dialog.getByRole('button', { name: /Upload 1/ }).click();
        await expect(dialog).toBeHidden();
        const checklist = tree.getByRole('button', { name: 'Checklist.md', exact: true });
        await tree.getByRole('button', { name: 'Collapse Refunds' }).click();
        await expect(checklist).toBeHidden();
        await tree.getByRole('button', { name: 'Expand Refunds' }).click();
        await checklist.click();
        await expect(checklist).toHaveAttribute('aria-current', 'page');
        await expect(page).toHaveURL(/file=/);
        const originalLink = page.url();
        await page.reload();
        await expect(page.getByRole('region', { name: 'Checklist.md' }).getByRole('heading', { name: 'Check', exact: true })).toBeVisible();
        await expect(crumb.locator('[aria-current="page"]')).toHaveText('Checklist.md');
        await crumb.getByRole('button', { name: 'Refunds' }).click();
        await menu('Checklist.md', 'Move to…');
        await dialog.getByRole('combobox').click();
        await page.getByRole('option', { name: 'Root directory', exact: true }).click();
        await submit();
        await crumb.getByRole('button', { name: 'Root directory', exact: true }).click();
        await expect(card('Operations', 1)).toBeVisible();
        await expect(page).toHaveURL(/[?&]folder=dory(?:&|$)/);
        await page.goBack();
        await expect(crumb.getByRole('button', { name: 'Refunds' })).toBeVisible();
        await page.goForward();
        await page.locator('section').getByRole('button', { name: 'Checklist.md', exact: true }).dragTo(card('Operations', 1));
        await expect(card('Operations', 2)).toBeVisible();
        await page.goto(originalLink);
        await expect(crumb.locator('[aria-current="page"]')).toHaveText('Checklist.md');
        await expect(crumb.getByRole('button', { name: 'Refunds' })).toHaveCount(0);
        await expect(page).not.toHaveURL(originalLink);
        await crumb.getByRole('button', { name: 'Root directory', exact: true }).click();
        await tree.getByRole('button', { name: 'Collapse Operations' }).click();
        await expect(tree.getByRole('button', { name: /^Orders \d/ })).toBeHidden();
        await tree.getByRole('button', { name: 'Expand Operations' }).click();
        await tree.getByRole('button', { name: 'Orders 1', exact: true }).click();
        await tree.getByRole('button', { name: 'Actions for Refunds' }).click();
        await page.getByRole('menuitem', { name: 'Move to…' }).click();
        await dialog.getByRole('combobox').click();
        await page.getByRole('option', { name: 'Root directory', exact: true }).click();
        await submit();
        await crumb.getByRole('button', { name: 'Root directory', exact: true }).click();
        await card('Refunds', 1).dragTo(card('Operations', 1));
        await expect(card('Operations', 2)).toBeVisible();
        await newItem('New document');
        await dialog.getByLabel('Document title').fill('Policy');
        await dialog.getByLabel('Markdown content').fill('# Root policy');
        await submit();
        await page.getByRole('searchbox').fill('Policy');
        await expect(tree.getByRole('button').filter({ hasText: name }).filter({ hasText: 'Policy.md' })).toHaveCount(2);
        await expect(tree).toContainText('Operations / Refunds / Policy.md');
        await tree
            .getByRole('button', { name: /Refunds \/ Policy.md/ })
            .filter({ hasText: name })
            .click();
        await expect(page.getByRole('region', { name: 'Policy.md' }).getByRole('heading', { name: 'Refund window' })).toBeVisible();
        await crumb.getByRole('button', { name: 'Refunds', exact: true }).click();
        await menu('Policy.md', 'Rename');
        await dialog.getByRole('textbox').fill('Updated policy.md');
        await submit();
        await page.emulateMedia({ colorScheme: 'dark' });
        await expect(page.locator('html')).toHaveClass(/dark/);
        await page.setViewportSize({ width: 390, height: 844 });
        await page.getByRole('button', { name: 'Directory', exact: true }).click();
        await dialog.getByRole('button', { name: 'Operations 2', exact: true }).click();
        await expect(dialog).toBeHidden();
        await expect(crumb.getByRole('button', { name: 'Operations' })).toHaveAttribute('aria-current', 'page');
        await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        await page.getByRole('button', { name: 'Directory', exact: true }).click();
        await dialog.getByRole('button', { name: 'Verified Queries', exact: true }).click();
        await page.getByRole('table').getByRole('button', { name: 'Refund SQL', exact: true }).click();
        await expect(page.getByRole('button', { name: 'Open in workspace' })).toBeVisible();
        await expect(page.getByRole('heading', { name: 'Linked Knowledge Sources' })).toHaveCount(0);
        await page.goto('/' + slug + '/knowledge/' + knowledgeModelId + '?tab=documents&file=' + source!.id);
        const preview = page.getByRole('region', { name: 'Updated policy.md' });
        await expect(preview.getByRole('heading', { name: 'Refund window' })).toBeVisible();
        await preview.getByRole('button', { name: 'Edit', exact: true }).click();
        await expect(preview.getByLabel('Markdown content')).toHaveValue('# Refund window');
        await preview.getByRole('button', { name: 'Cancel', exact: true }).click();
        await expect(preview.getByRole('heading', { name: 'Refund window' })).toBeVisible();
    } finally {
        await action('knowledge.delete', scope, 'knowledge.delete');
    }
});

test('creates in a targeted directory, retries only failed uploads and returns to the Markdown reader', async ({ page, request }) => {
    test.setTimeout(180_000);
    page.setDefaultTimeout(20_000);
    await page.goto('/');
    await openDataSources(page);
    const slug = new URL(page.url()).pathname.split('/')[1]!;
    const action = knowledgeActions(request);
    const { connections } = await action<{ connections: { connection: { id: string } }[] }>('connection.list', {});
    const name = 'Folder actions ' + randomUUID().slice(0, 8);
    const model = await action<{ id: string }>('knowledge.create', { name, connectionIds: [connections[0]!.connection.id] });
    const scope = { knowledgeModelId: model.id };
    const url = '/' + slug + '/knowledge/' + model.id;
    const dialog = page.getByRole('dialog');
    const tree = page.getByRole('navigation', { name: 'Directory' });
    const crumbs = page.getByRole('navigation', { name: 'Folder path' });
    const choose = async (item: string) => page.getByRole('menuitem', { name: item, exact: true }).click();
    const save = async () => dialog.getByRole('button', { name: 'Save', exact: true }).click();
    const cancel = async () => dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    const folder = async (name: string, parentId: string | null = null) =>
        (await action<{ id: string }>('knowledge.changeDirectory', { ...scope, change: { operation: 'create', name, parentId } })).id;
    try {
        const ops = await folder('Operations');
        const orders = await folder('Orders', ops);
        const returns = await folder('Returns', orders);
        const support = await folder('Support', ops);
        await page.goto(url + '?folder=' + ops);
        const ordersMenu = page.locator('section').getByRole('button', { name: 'Actions for Orders', exact: true });
        await ordersMenu.click();
        await choose('New folder');
        await expect(dialog).toContainText('Operations / Orders');
        await dialog.getByLabel('Name', { exact: true }).fill('Returns');
        await save();
        await expect(page.getByText(/already exists/i).first()).toBeVisible();
        await expect(page).toHaveURL(new RegExp('folder=' + ops));
        await dialog.getByLabel('Name', { exact: true }).fill('Exchanges');
        await save();
        await expect(page).toHaveURL(new RegExp('folder=' + orders));
        await expect(page.getByRole('button', { name: 'Exchanges 0 documents' })).toBeVisible();
        await page.goBack();
        await expect(crumbs.getByRole('button', { name: 'Operations' })).toHaveAttribute('aria-current', 'page');
        await tree.getByRole('button', { name: 'Actions for Returns' }).click();
        await choose('New document');
        await expect(dialog).toContainText('Operations / Orders / Returns');
        await cancel();
        await expect(page).toHaveURL(new RegExp('folder=' + ops));
        await tree.getByRole('button', { name: 'Actions for Returns' }).click();
        await choose('New document');
        await dialog.getByLabel('Document title').fill('Window');
        await dialog.getByLabel('Markdown content').fill('# Returns policy');
        await save();
        await expect(page).toHaveURL(new RegExp('folder=' + returns));
        await expect(tree.getByRole('button', { name: 'Orders 1', exact: true })).toBeVisible();
        await page.reload();
        await expect(tree.getByRole('button', { name: 'Window.md', exact: true })).toBeVisible();
        await tree.getByRole('button', { name: 'Actions for Orders' }).click();
        await choose('Rename');
        await dialog.getByLabel('Name', { exact: true }).fill('Orders 2026');
        await save();
        await expect(crumbs.getByRole('button', { name: 'Orders 2026', exact: true })).toBeVisible();
        await expect(page).toHaveURL(new RegExp('folder=' + returns));
        await page.getByRole('searchbox').fill('Window');
        await expect(tree).toContainText('Operations / Orders 2026 / Returns / Window.md');
        await page.getByRole('searchbox').fill('');
        // The mobile tree opens the same actions for a sibling without first entering it.
        await page.setViewportSize({ width: 390, height: 844 });
        await page.getByRole('button', { name: 'Directory', exact: true }).click();
        await dialog.getByRole('button', { name: 'Actions for Support' }).click();
        await choose('Import Markdown files…');
        await expect(dialog).toContainText('Operations / Support');
        const attempts: string[] = [];
        await page.route('**/api/actions/execute', async route => {
            const body = route.request().postDataJSON();
            if (body.actionId === 'knowledge.createKnowledgeSource') {
                attempts.push(body.input.fileName);
                if (body.input.fileName === 'Retry.md' && attempts.filter(name => name === 'Retry.md').length === 1)
                    return route.fulfill({ status: 503, json: { ok: false, message: 'Temporary upload failure' } });
            }
            await route.fallback();
        });
        await dialog
            .locator('input[type=file]')
            .setInputFiles(['Saved.md', 'Retry.md'].map(fileName => ({ name: fileName, mimeType: 'text/markdown', buffer: Buffer.from('# Uploaded') })));
        await dialog.getByRole('button', { name: /Upload 2/ }).click();
        await expect(dialog.getByText('Saved.md', { exact: true })).toHaveCount(0);
        await expect(dialog.getByText('Retry.md', { exact: true })).toBeVisible();
        await expect(page).toHaveURL(new RegExp('folder=' + returns));
        await dialog.getByRole('button', { name: /Upload 1/ }).click();
        await expect(page).toHaveURL(new RegExp('folder=' + support));
        expect(attempts.sort()).toEqual(['Retry.md', 'Retry.md', 'Saved.md']);
        await page.getByRole('button', { name: 'Saved.md', exact: true }).click();
        const preview = page.getByRole('region', { name: 'Saved.md' });
        const edit = preview.getByRole('button', { name: 'Edit', exact: true });
        const body = preview.getByLabel('Markdown content');
        await expect(preview.getByRole('heading', { name: 'Uploaded', exact: true })).toBeVisible();
        await edit.click();
        await body.fill('# Discard draft');
        await expect(page).toHaveURL(/file=/);
        await action('knowledge.updateKnowledgeSource', { ...scope, id: new URL(page.url()).searchParams.get('file'), contentText: '# Server revision' });
        // Returning to the tab refreshes the open document. Directory listings do not poll.
        const latest = page.waitForResponse(
            response => response.url().endsWith('/api/actions/execute') && response.request().postDataJSON()?.actionId === 'knowledge.getKnowledgeSource',
        );
        await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));
        expect((await (await latest).json()).data.contentText).toBe('# Server revision');
        await expect(preview.getByRole('alert')).toContainText('The document changed');
        await expect(preview.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
        await expect(body).toHaveValue('# Discard draft');
        await crumbs.getByRole('button', { name: 'Support', exact: true }).click();
        const guard = page.getByRole('alertdialog');
        await guard.getByRole('button', { name: 'Keep editing' }).click();
        await expect(body).toHaveValue('# Discard draft');
        await page.goBack();
        await guard.getByRole('button', { name: 'Keep editing' }).click();
        await expect(body).toHaveValue('# Discard draft');
        await preview.getByRole('button', { name: 'Cancel', exact: true }).click();
        await expect(preview.getByRole('heading', { name: 'Server revision', exact: true })).toBeVisible();
        await edit.click();
        await body.fill('# Revised upload');
        let failSave = true;
        await page.route('**/api/actions/execute', async route => {
            if (route.request().postDataJSON().actionId === 'knowledge.updateKnowledgeSource' && failSave) {
                failSave = false;
                return route.fulfill({ status: 503, json: { ok: false, message: 'Unable to save this revision' } });
            }
            await route.fallback();
        });
        await preview.getByRole('button', { name: 'Save', exact: true }).click();
        await expect(page.getByText('Unable to save this revision', { exact: true })).toBeVisible();
        await expect(body).toHaveValue('# Revised upload');
        await preview.getByRole('button', { name: 'Save', exact: true }).click();
        await expect(preview.getByRole('heading', { name: 'Revised upload', exact: true })).toBeVisible();
        await edit.click();
        await body.fill('# Unpublished');
        await page.getByRole('button', { name: 'Directory', exact: true }).click();
        await dialog.getByRole('button', { name: 'Retry.md', exact: true }).click();
        await guard.getByRole('button', { name: 'Discard changes' }).click();
        await expect(dialog).toBeHidden();
        await expect(page.getByRole('region', { name: 'Retry.md' }).getByRole('heading', { name: 'Uploaded' })).toBeVisible();
        await page.goBack();
        await expect(preview.getByRole('heading', { name: 'Revised upload' })).toBeVisible();
        await page.goForward();
        await expect(crumbs.locator('[aria-current="page"]')).toHaveText('Retry.md');
        await crumbs.getByRole('button', { name: 'Root directory', exact: true }).click();
        await page.getByRole('button', { name: 'Directory', exact: true }).click();
        await dialog.getByRole('button', { name: 'Knowledge base actions for ' + name, exact: true }).click();
        await choose('New document');
        await expect(dialog.getByText(/Target folder: Folder actions/)).toBeVisible();
        await dialog.getByLabel('Document title').fill('Overview');
        await dialog.getByLabel('Markdown content').fill('# Root');
        await save();
        await expect(page).toHaveURL(/[?&]folder=dory(?:&|$)/);
        const { sources } = await action<{ sources: { fileName: string; folderId: string | null }[] }>('knowledge.listKnowledgeSources', scope);
        expect(sources.map(({ fileName, folderId }) => [fileName, folderId]).sort()).toEqual([
            ['Overview.md', null],
            ['RULES.md', null],
            ['Retry.md', support],
            ['Saved.md', support],
            ['Window.md', returns],
        ]);
        // Render the same real directory with read-only permissions.
        await page.route('**/api/actions/execute', async route => {
            if (route.request().postDataJSON().actionId !== 'knowledge.listDirectory') return route.fallback();
            const response = await route.fetch();
            const body = await response.json();
            return route.fulfill({ response, json: { ...body, data: { ...body.data, canWrite: false } } });
        });
        await page.reload();
        await expect(page.getByRole('button', { name: 'Knowledge base actions for ' + name, exact: true })).toHaveCount(0);
        await page.getByRole('button', { name: 'Overview.md', exact: true }).click();
        await expect(page.getByRole('region', { name: 'Overview.md' }).getByRole('heading', { name: 'Root', exact: true })).toBeVisible();
        await expect(page.getByRole('region', { name: 'Overview.md' }).getByRole('button', { name: 'Edit', exact: true })).toHaveCount(0);
        await page.keyboard.press('Escape');
        await page.getByRole('button', { name: 'Directory', exact: true }).click();
        await expect(dialog.getByRole('button', { name: 'Operations 3', exact: true })).toBeVisible();
        await expect(dialog.getByRole('button', { name: /Actions for/ })).toHaveCount(0);
        await dialog.getByRole('button', { name: 'RULES.md', exact: true }).click();
        const ruleViewer = page.getByRole('region', { name: 'RULES.md' });
        await expect(ruleViewer).toContainText('已验证查询');
        await expect(ruleViewer.getByRole('button', { name: 'Edit', exact: true })).toHaveCount(0);
    } finally {
        await action('knowledge.delete', scope, 'knowledge.delete');
    }
});

test('Markdown reader and editor omit redundant metadata and preserve the document connection on save', async ({ page, request }) => {
    await page.goto('/');
    await openDataSources(page);
    const slug = new URL(page.url()).pathname.split('/')[1];
    const action = knowledgeActions(request);
    const { connections } = await action<{ connections: { connection: { id: string } }[] }>('connection.list', {});
    const connectionId = connections[0]!.connection.id;
    const { id: knowledgeModelId } = await action<{ id: string }>('knowledge.create', {
        name: 'Document metadata ' + randomUUID().slice(0, 8),
        connectionIds: [connectionId],
    });
    const scope = { knowledgeModelId };
    try {
        const fileName = 'Example.md';
        const { id } = await action<{ id: string }>('knowledge.createKnowledgeSource', { ...scope, fileName, contentText: '# Example', connectionId });
        await page.goto('/' + slug + '/knowledge/' + knowledgeModelId + '?file=' + id);
        const document = page.getByRole('region', { name: fileName });
        await expect(document.getByRole('heading', { name: 'Example', exact: true })).toBeVisible();
        await expect(document.getByText('markdown', { exact: true })).toHaveCount(0);
        await expect(document.getByText('Local file', { exact: true })).toBeVisible();

        await document.getByRole('button', { name: 'Edit', exact: true }).click();
        await expect(document.getByRole('combobox')).toHaveCount(0);
        await expect(document.getByText('markdown', { exact: true })).toHaveCount(0);
        await expect(document.getByText(/^\d+(\.\d+)? (B|KB|MB)$/)).toHaveCount(0);
        await document.getByLabel('Markdown content').fill('# Updated example');
        await document.getByRole('button', { name: 'Save', exact: true }).click();
        await expect(document.getByRole('heading', { name: 'Updated example', exact: true })).toBeVisible();
        expect(await action<{ connectionId: string | null }>('knowledge.getKnowledgeSource', { ...scope, id })).toMatchObject({ connectionId });
    } finally {
        await action('knowledge.delete', scope, 'knowledge.delete');
    }
});

test('adds content from the header to the active knowledge base and folder', async ({ page, request }) => {
    test.setTimeout(120_000);
    page.setDefaultTimeout(10_000);
    const action = knowledgeActions(request);
    const { connections } = await action<{ connections: { connection: { id: string } }[] }>('connection.list', {});
    const createdIds: string[] = [];
    const createModel = async (prefix: string) => {
        const model = await action<{ id: string; name: string; organizationId: string }>('knowledge.create', {
            name: prefix + ' ' + randomUUID(),
            connectionIds: [connections[0]!.connection.id],
        });
        createdIds.push(model.id);
        return model;
    };
    const add = page.getByRole('button', { name: 'Add content', exact: true });
    const item = (name: string) => page.getByRole('menuitem', { name, exact: true });
    const dialog = page.getByRole('dialog');
    try {
        const first = await createModel('Finance');
        const second = await createModel('Research');
        await page.goto('/' + first.organizationId + '/knowledge/' + first.id);
        const tree = page.getByRole('navigation', { name: 'Directory' });
        await tree.getByRole('button', { name: second.name, exact: true }).click();
        await expect(page).toHaveURL(new RegExp(second.id));
        await expect(add).toBeEnabled();
        await add.press('Enter');
        await expect(page.getByRole('menuitem')).toHaveText([
            'New document',
            'New folder',
            'Import Markdown files…',
            'Add databases and tables',
            'Add Verified Query',
            'Connect external sources',
            'Generate from database…',
        ]);
        await item('New folder').click();
        await expect(dialog).toContainText(second.name);
        await dialog.getByLabel('Name', { exact: true }).fill('Reports');
        await dialog.getByRole('button', { name: 'Save', exact: true }).click();
        await page.getByRole('button', { name: 'Reports 0 documents', exact: true }).click();
        await add.click();
        await item('New document').click();
        await expect(dialog).toContainText(second.name + ' / Reports');
        await dialog.getByLabel('Document title').fill('Summary');
        await dialog.getByLabel('Markdown content').fill('# Summary');
        await dialog.getByRole('button', { name: 'Save', exact: true }).click();
        await tree.getByRole('button', { name: 'Summary.md', exact: true }).click();

        await page.setViewportSize({ width: 390, height: 844 });
        await add.click();
        const chooser = page.waitForEvent('filechooser');
        await item('Import Markdown files…').click();
        await (await chooser).setFiles(['Annual.md', 'Quarterly.md'].map(name => ({ name, mimeType: 'text/markdown', buffer: Buffer.from('# Report') })));
        await expect(dialog).toContainText(second.name + ' / Reports');
        await dialog.getByRole('button', { name: /Upload 2/ }).click();
        await expect(dialog).toBeHidden();
        const { sources } = await action<{ sources: { fileName: string; folderId: string | null }[] }>('knowledge.listKnowledgeSources', { knowledgeModelId: second.id });
        const reports = sources.filter(source => ['Summary.md', 'Annual.md', 'Quarterly.md'].includes(source.fileName));
        expect(reports).toHaveLength(3);
        expect(reports[0]!.folderId).toBeTruthy();
        expect(new Set(reports.map(source => source.folderId)).size).toBe(1);

        for (const [provider, title] of [
            ['Local folder', 'Local folder'],
            ['GitHub repository', 'Connect GitHub'],
            ['Linear', 'Connect Linear'],
            ['Google Drive', 'Google Drive'],
        ] as const) {
            await add.click();
            await item('Connect external sources').press('ArrowRight');
            await item(provider).click();
            await expect(page.getByRole('dialog', { name: title, exact: true })).toBeVisible();
            await page.keyboard.press('Escape');
            await expect(dialog).toBeHidden();
        }
        await add.click();
        await item('Generate from database…').click();
        await expect(page.getByRole('dialog', { name: 'Generate from database', exact: true })).toBeVisible();

        await page.goto('/' + second.organizationId + '/knowledge/' + second.id + '?tab=queries&folder=' + reports[0]!.folderId);
        await add.click();
        await item('New document').click();
        await expect(dialog.getByText('Target folder: ' + second.name, { exact: true })).toBeVisible();
    } finally {
        for (const knowledgeModelId of createdIds) await action('knowledge.delete', { knowledgeModelId }, 'knowledge.delete');
    }
});
