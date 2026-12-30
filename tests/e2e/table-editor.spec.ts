import { expect, type Page } from '@playwright/test';

import { expectAppHealthy, test } from './fixtures';
import { createWorkbenchConnection, mockWorkbenchApis, openMockConnectionConsole } from './helpers/workbench';

async function pasteIntoGrid(page: Page, text: string) {
    const grid = page.getByTestId('vtable-surface').locator('> div[tabindex="0"]');
    await grid.focus();
    await grid.evaluate((element: HTMLElement, clipboardText: string) => {
        const clipboardData = new DataTransfer();
        clipboardData.setData('text/plain', clipboardText);
        element.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }));
    }, text);
}

test('edits SQLite table rows through the pending changes workflow', async ({ page, appErrors }) => {
    test.setTimeout(180_000);

    const connection = createWorkbenchConnection({
        id: 'sqlite-editor',
        name: 'SQLite Editor',
    }) as any;
    connection.connection.type = 'sqlite';
    connection.connection.engine = 'sqlite';
    connection.connection.database = 'demo';

    const rows = [
        { id: 1, name: 'one', note: 'first', count: 10, active: true, created_at: '2026-08-01', payload: { source: 'seed' } },
        { id: 2, name: 'two', note: 'second', count: 20, active: false, created_at: '2026-08-02', payload: { source: 'seed' } },
        ...Array.from({ length: 58 }, (_, index) => {
            const id = index + 3;
            return {
                id,
                name: id === 50 ? 'Falkland Islands (Malvinas)' : `name-${id}`,
                note: `note-${id}`,
                count: id * 10,
                active: id % 2 === 0,
                created_at: '2026-08-03',
                payload: { source: 'seed' },
            };
        }),
    ];
    let rejectCommit = false;
    let createdExportPlan: Record<string, unknown> | null = null;
    let exportCreated = false;

    await mockWorkbenchApis(page, { initialConnections: [connection] });
    await page.route('**/api/table-exports/export-e2e', route =>
        route.fulfill({
            status: 200,
            contentType: 'text/csv; charset=utf-8',
            headers: { 'content-disposition': 'attachment; filename="numbers.csv"' },
            body: 'id,name\n1,one\n',
        }),
    );
    await page.route('**/api/actions/execute', async route => {
        const payload = route.request().postDataJSON() as {
            actionId?: string;
            input?: {
                table?: string;
                plan?: Record<string, unknown>;
                rows?: Array<{
                    key: Record<string, unknown>;
                    changes: Array<{ column: string; originalValue: unknown; nextValue: unknown }>;
                }>;
            };
        };
        const success = async (data: unknown) =>
            route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify({
                    ok: true,
                    data,
                    execution: {
                        actionId: payload.actionId,
                        runId: 'e2e-run',
                        startedAt: new Date().toISOString(),
                        finishedAt: new Date().toISOString(),
                    },
                }),
            });

        if (payload.actionId === 'connection.list') {
            await success({ connections: [connection] });
            return;
        }
        if (payload.actionId === 'connection.get') {
            await success(connection);
            return;
        }
        if (payload.actionId === 'connection.connect') {
            await success({ connectionId: 'sqlite-editor', identityId: 'identity-1', status: 'Connected' });
            return;
        }
        if (payload.actionId === 'schema.listDatabases') {
            await success({ databases: [{ label: 'demo', value: 'demo' }] });
            return;
        }
        if (payload.actionId === 'schema.listTables') {
            await success({
                tables: [
                    { label: 'numbers', value: 'numbers' },
                    { label: 'read_only', value: 'read_only' },
                ],
            });
            return;
        }
        if (payload.actionId === 'schema.listViews') {
            await success({ views: [] });
            return;
        }
        if (payload.actionId === 'tab.list') {
            await success([]);
            return;
        }
        if (payload.actionId === 'tab.create' || payload.actionId === 'tab.save') {
            await success((payload.input as any)?.state ?? {});
            return;
        }
        if (payload.actionId === 'tab.delete') {
            await success({ deleted: true });
            return;
        }
        if (payload.actionId === 'schema.describeTable') {
            const hasPrimaryKey = payload.input?.table !== 'read_only';
            await success({
                columns: [
                    { columnName: 'id', columnType: 'INTEGER', nullable: false, isPrimaryKey: hasPrimaryKey },
                    { columnName: 'name', columnType: 'TEXT', nullable: false, isPrimaryKey: false },
                    { columnName: 'note', columnType: 'TEXT', nullable: true, isPrimaryKey: false },
                    { columnName: 'count', columnType: 'INTEGER', nullable: false, isPrimaryKey: false },
                    { columnName: 'active', columnType: 'BOOLEAN', nullable: false, isPrimaryKey: false },
                    { columnName: 'created_at', columnType: 'DATE', nullable: false, isPrimaryKey: false },
                    { columnName: 'payload', columnType: 'JSON', nullable: true, isPrimaryKey: false },
                ],
            });
            return;
        }
        if (payload.actionId === 'table.getProperties') {
            await success({
                properties: {
                    engine: 'sqlite',
                    totalRows: 1000,
                    primaryKey: payload.input?.table === 'read_only' ? null : 'id',
                },
            });
            return;
        }
        if (payload.actionId === 'table.getStats') {
            await success({ stats: { rowCount: 1000, partitions: [], partitionCount: 0, partCount: 0, activeMutations: [] } });
            return;
        }
        if (payload.actionId === 'table.preview') {
            await success({
                queryResultSets: [
                    {
                        columns: [
                            { name: 'id', type: 'INTEGER' },
                            { name: 'name', type: 'TEXT' },
                            { name: 'note', type: 'TEXT' },
                            { name: 'count', type: 'INTEGER' },
                            { name: 'active', type: 'BOOLEAN' },
                            { name: 'created_at', type: 'DATE' },
                            { name: 'payload', type: 'JSON' },
                        ],
                        totalRows: 1000,
                        unfilteredTotalRows: 1000,
                    },
                ],
                results: [rows.map(row => ({ ...row }))],
            });
            return;
        }
        if (payload.actionId === 'table.export.list') {
            await success({
                rows: exportCreated
                    ? [
                          {
                              id: 'export-e2e',
                              status: 'completed',
                              phase: 'completed',
                              plan: createdExportPlan,
                              processedRows: 1000,
                              batchCount: 1,
                              byteSize: 14,
                              fileName: 'numbers.csv',
                              downloadUrl: '/api/table-exports/export-e2e',
                              errorMessage: null,
                              artifactExpiresAt: '2026-08-13T00:00:00.000Z',
                              createdAt: '2026-08-06T00:00:00.000Z',
                          },
                      ]
                    : [],
                nextCursor: null,
            });
            return;
        }
        if (payload.actionId === 'table.export.create') {
            createdExportPlan = payload.input?.plan ?? null;
            exportCreated = true;
            await success({
                id: 'export-e2e',
                status: 'queued',
                phase: 'queued',
                plan: createdExportPlan,
                processedRows: 0,
                batchCount: 0,
                byteSize: null,
                fileName: null,
                downloadUrl: null,
                errorMessage: null,
                artifactExpiresAt: null,
                createdAt: '2026-08-06T00:00:00.000Z',
            });
            return;
        }
        if (payload.actionId === 'table.commitUpdates') {
            if (rejectCommit) {
                await route.fulfill({
                    status: 409,
                    contentType: 'application/json',
                    body: JSON.stringify({
                        ok: false,
                        code: 'ACTION_EXECUTION_FAILED',
                        message: 'The row changed after it was loaded.',
                        details: { code: 'TABLE_MUTATION_CONFLICT', rowIndex: 0 },
                    }),
                });
                return;
            }
            for (const update of payload.input?.rows ?? []) {
                const row = rows.find(item => item.id === update.key.id);
                if (!row) continue;
                for (const change of update.changes) {
                    (row as Record<string, unknown>)[change.column] = change.nextValue;
                }
            }
            await success({
                updatedRows: payload.input?.rows?.length ?? 0,
                updatedCells: payload.input?.rows?.reduce((total, row) => total + row.changes.length, 0) ?? 0,
                atomicity: 'atomic',
            });
            return;
        }

        await success({});
    });

    await openMockConnectionConsole(page, connection);
    await page.getByRole('button', { name: /Insert select for numbers/i }).click();

    const nameCell = page.locator('[data-cell="0@@name"]');
    await expect(nameCell).toContainText('one');
    await expect(page.locator('[data-cell="0@@payload"] [data-renderer="json"]')).toHaveCount(1);
    const tableBrowserLayoutBox = await page.getByTestId('table-browser-layout').boundingBox();
    const searchBox = await page.getByPlaceholder('Search (Ctrl/Cmd+F to focus)').boundingBox();
    expect(tableBrowserLayoutBox).not.toBeNull();
    expect(searchBox).not.toBeNull();
    expect(searchBox!.y - tableBrowserLayoutBox!.y).toBeCloseTo(4, 0);
    const subTabsFooter = page.getByTestId('table-subtabs-footer');
    const pagination = page.getByTestId('data-preview-pagination');
    await expect(subTabsFooter).toBeVisible();
    await expect(pagination).toBeVisible();
    const exportTrigger = page.getByTestId('data-preview-export-trigger');
    await expect(exportTrigger).toBeVisible();
    const exportTriggerBox = await exportTrigger.boundingBox();
    expect(exportTriggerBox).not.toBeNull();
    await exportTrigger.click();
    const exportPanel = page.getByTestId('data-preview-export-panel');
    await expect(exportPanel).toBeVisible();
    await expect(page.getByText('Columns (7/7)')).toBeVisible();
    const expectedPanelHeight = Math.min(560, page.viewportSize()!.height - 32);
    await expect.poll(async () => (await exportPanel.boundingBox())?.height).toBeCloseTo(expectedPanelHeight, 0);
    const panelHeight = (await exportPanel.boundingBox())?.height;
    const firstExportColumn = exportPanel.locator('[data-export-column]').first();
    await expect(firstExportColumn).toHaveAttribute('data-export-column', 'id');
    await firstExportColumn.getByRole('checkbox').click();
    await expect(firstExportColumn).toHaveAttribute('data-export-column', 'id');
    await firstExportColumn.getByRole('checkbox').click();
    await exportPanel.getByRole('tab', { name: 'Recent' }).click();
    await expect.poll(async () => (await exportPanel.boundingBox())?.height).toBe(panelHeight);
    await exportPanel.getByRole('tab', { name: 'New export' }).click();
    const automaticDownload = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Start export' }).click();
    expect((await automaticDownload).suggestedFilename()).toBe('numbers.csv');
    await expect.poll(() => createdExportPlan).not.toBeNull();
    expect(createdExportPlan).toMatchObject({
        version: 1,
        source: { kind: 'table', connectionId: 'sqlite-editor', database: 'demo', table: 'numbers' },
        columns: ['id', 'name', 'note', 'count', 'active', 'created_at', 'payload'],
        operations: { filters: [], search: null, sort: null },
        output: { format: 'csv' },
    });
    await page.keyboard.press('Escape');
    await expect(pagination.getByRole('button', { name: 'First page' })).toHaveCount(0);
    await expect(pagination.getByText('Go to', { exact: true })).toHaveCount(0);
    const subTabsFooterBox = await subTabsFooter.boundingBox();
    const paginationBox = await pagination.boundingBox();
    const dataTabBox = await subTabsFooter.getByRole('tab', { name: 'Data' }).boundingBox();
    const nameCellBox = await nameCell.boundingBox();
    expect(subTabsFooterBox).not.toBeNull();
    expect(paginationBox).not.toBeNull();
    expect(exportTriggerBox!.x).toBeGreaterThan(paginationBox!.x + paginationBox!.width / 2);
    expect(dataTabBox).not.toBeNull();
    expect(nameCellBox).not.toBeNull();
    expect(subTabsFooterBox!.height).toBeCloseTo(28, 0);
    expect(dataTabBox!.height).toBeLessThanOrEqual(24);
    expect(paginationBox!.height).toBeLessThanOrEqual(24);
    expect(Math.abs(paginationBox!.y + paginationBox!.height / 2 - (subTabsFooterBox!.y + subTabsFooterBox!.height / 2))).toBeLessThanOrEqual(1);
    expect(dataTabBox!.x + dataTabBox!.width).toBeLessThan(paginationBox!.x);
    expect(subTabsFooterBox!.y).toBeGreaterThan(nameCellBox!.y + nameCellBox!.height);

    const gridScroller = page.getByTestId('vtable-surface').locator('.ReactVirtualized__Grid.bg-card').last();
    await gridScroller.evaluate(element => {
        element.scrollTop = 49 * 32;
        element.dispatchEvent(new Event('scroll'));
    });
    const distantNameCell = page.locator('[data-cell="49@@name"]');
    await expect(distantNameCell).toBeVisible();
    const widthBeforeSelection = await distantNameCell.evaluate(element => element.getBoundingClientRect().width);
    await distantNameCell.click();
    await expect.poll(() => distantNameCell.evaluate(element => element.getBoundingClientRect().width)).toBeCloseTo(widthBeforeSelection, 5);
    await gridScroller.evaluate(element => {
        element.scrollTop = 0;
        element.dispatchEvent(new Event('scroll'));
    });
    await expect(nameCell).toBeVisible();

    const originalViewport = page.viewportSize();
    await page.setViewportSize({ width: 720, height: 720 });
    const compactFooterMetrics = await subTabsFooter.evaluate(element => ({
        clientHeight: element.clientHeight,
        clientWidth: element.clientWidth,
        offsetHeight: element.offsetHeight,
        overflowY: getComputedStyle(element).overflowY,
        scrollWidth: element.scrollWidth,
    }));
    expect(compactFooterMetrics.offsetHeight).toBe(28);
    expect(compactFooterMetrics.overflowY).toBe('hidden');
    expect(compactFooterMetrics.scrollWidth).toBeGreaterThan(compactFooterMetrics.clientWidth);
    const footerScrollLeft = await subTabsFooter.evaluate(element => {
        element.scrollLeft = element.scrollWidth;
        return element.scrollLeft;
    });
    expect(footerScrollLeft).toBeGreaterThan(0);
    if (originalViewport) {
        await page.setViewportSize(originalViewport);
    }

    const pendingButton = page.getByRole('button', { name: /^Changes \(/ });
    const undoButton = page.getByRole('button', { name: 'Undo edit', exact: true });
    const redoButton = page.getByRole('button', { name: 'Redo edit', exact: true });
    await expect(pendingButton).toHaveCount(0);
    await expect(undoButton).toHaveCount(0);
    await expect(redoButton).toHaveCount(0);
    await expect(page.getByRole('button', { name: /^Row identity:/ })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Current SQL', exact: true })).toBeVisible();
    const firstNameCell = page.locator('[data-cell="0@@name"]');
    const secondNameCell = page.locator('[data-cell="1@@name"]');
    const thirdNameCell = page.locator('[data-cell="2@@name"]');
    const gridContainer = page.getByTestId('vtable-surface').locator('> div[tabindex="0"]');
    const undoShortcut = process.platform === 'darwin' ? 'Meta+Z' : 'Control+Z';
    const redoShortcut = process.platform === 'darwin' ? 'Meta+Shift+Z' : 'Control+Shift+Z';
    const additiveSelectionModifier = process.platform === 'darwin' ? 'Meta' : 'Control';

    await firstNameCell.click();
    await thirdNameCell.click({ modifiers: [additiveSelectionModifier] });
    await expect(firstNameCell).toHaveAttribute('data-selected', 'true');
    await expect(secondNameCell).not.toHaveAttribute('data-selected', 'true');
    await expect(thirdNameCell).toHaveAttribute('data-selected', 'true');
    await expect.poll(() => firstNameCell.evaluate(element => getComputedStyle(element).outlineStyle)).toBe('solid');
    await expect.poll(() => thirdNameCell.evaluate(element => getComputedStyle(element).outlineStyle)).toBe('solid');
    await expect.poll(() => firstNameCell.evaluate(element => getComputedStyle(element).outlineWidth)).toBe('1px');
    await expect.poll(() => thirdNameCell.evaluate(element => getComputedStyle(element).outlineWidth)).toBe('1px');
    await expect.poll(() => firstNameCell.evaluate(element => getComputedStyle(element).boxShadow)).toBe('none');
    await expect.poll(() => thirdNameCell.evaluate(element => getComputedStyle(element).boxShadow)).toBe('none');
    await thirdNameCell.click({ button: 'right' });
    await expect(page.getByRole('menuitem', { name: 'Set selected cells (2)' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menu')).toHaveCount(0);

    await thirdNameCell.click({ modifiers: [additiveSelectionModifier] });
    await expect(firstNameCell).toHaveAttribute('data-selected', 'true');
    await expect(thirdNameCell).not.toHaveAttribute('data-selected', 'true');

    await firstNameCell.click();
    await thirdNameCell.click({ modifiers: ['Shift'] });
    await expect(page.getByText('Type to set all selected cells, or press Cmd/Ctrl+V to paste.').first()).toBeVisible();
    await page.getByRole('button', { name: 'Done', exact: true }).first().click();
    await expect(page.getByRole('tooltip')).toHaveCount(0);
    await gridContainer.focus();
    await page.keyboard.press('b');
    const bulkNameEditor = thirdNameCell.locator('input');
    await expect(bulkNameEditor).toBeFocused();
    await bulkNameEditor.fill('bulk-name');
    await bulkNameEditor.press('Enter');
    await expect(firstNameCell).toContainText('bulk-name');
    await expect(secondNameCell).toContainText('bulk-name');
    await expect(thirdNameCell).toContainText('bulk-name');
    await expect(page.getByRole('button', { name: 'Changes (3)', exact: true })).toBeVisible();
    await expect(undoButton).toBeEnabled();
    await expect(redoButton).toHaveCount(0);
    const closeToastButton = page.getByRole('button', { name: 'Close toast' }).first();
    await expect(closeToastButton).toBeVisible();
    await closeToastButton.click();
    await gridContainer.press(undoShortcut);
    await expect(firstNameCell).toContainText('one');
    await expect(secondNameCell).toContainText('two');
    await expect(pendingButton).toHaveCount(0);
    await expect(undoButton).toHaveCount(0);
    await expect(redoButton).toBeEnabled();
    await gridContainer.press(redoShortcut);
    await expect(firstNameCell).toContainText('bulk-name');
    await gridContainer.press(undoShortcut);

    await pasteIntoGrid(page, 'pasted-name');
    await expect(firstNameCell).toContainText('pasted-name');
    await expect(secondNameCell).toContainText('pasted-name');
    await expect(thirdNameCell).toContainText('pasted-name');
    await expect(page.getByText('Updated 3 cells across 3 rows.')).not.toBeVisible();
    await gridContainer.press(undoShortcut);

    await firstNameCell.click();
    await pasteIntoGrid(page, 'alpha\talpha-note\nbeta\tbeta-note');
    await expect(firstNameCell).toContainText('alpha');
    await expect(page.locator('[data-cell="0@@note"]')).toContainText('alpha-note');
    await expect(secondNameCell).toContainText('beta');
    await expect(page.locator('[data-cell="1@@note"]')).toContainText('beta-note');
    await expect(page.getByRole('button', { name: 'Changes (4)', exact: true })).toBeVisible();
    await gridContainer.press(undoShortcut);

    const firstCountCell = page.locator('[data-cell="0@@count"]');
    const secondCountCell = page.locator('[data-cell="1@@count"]');
    await firstCountCell.click();
    await secondCountCell.click({ modifiers: ['Shift'] });
    await pasteIntoGrid(page, 'not-a-number');
    await expect(page.getByText(/Paste not applied:/)).toBeVisible();
    await expect(firstCountCell).toContainText('10');
    await expect(secondCountCell).toContainText('20');
    await expect(pendingButton).toHaveCount(0);

    await firstNameCell.click();
    await thirdNameCell.click({ modifiers: ['Shift'] });
    await thirdNameCell.click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Fill down' }).click();
    await expect(secondNameCell).toContainText('one');
    await expect(thirdNameCell).toContainText('one');
    await expect(page.getByRole('button', { name: 'Changes (2)', exact: true })).toBeVisible();
    await thirdNameCell.click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Revert selected changes' }).click();
    await expect(secondNameCell).toContainText('two');
    await expect(thirdNameCell).toContainText('name-3');
    await expect(pendingButton).toHaveCount(0);

    const firstNoteCell = page.locator('[data-cell="0@@note"]');
    const secondNoteCell = page.locator('[data-cell="1@@note"]');
    await firstNoteCell.click();
    await secondNoteCell.click({ modifiers: ['Shift'] });
    await secondNoteCell.click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Set selection to NULL' }).click();
    await expect(firstNoteCell).toContainText('NULL');
    await expect(secondNoteCell).toContainText('NULL');
    await gridContainer.press(undoShortcut);

    const firstActiveCell = page.locator('[data-cell="0@@active"]');
    const secondActiveCell = page.locator('[data-cell="1@@active"]');
    await firstActiveCell.click();
    await secondActiveCell.click({ modifiers: ['Shift'] });
    await secondActiveCell.click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Set selected cells (2)' }).click();
    const bulkBooleanEditor = secondActiveCell.getByRole('combobox', { name: 'active' });
    await bulkBooleanEditor.click();
    await page.keyboard.press('Escape');
    await expect(bulkBooleanEditor).toHaveCount(0);
    await gridScroller.evaluate(element => {
        element.scrollTop = 0;
        element.dispatchEvent(new Event('scroll'));
    });
    await expect(firstActiveCell).toContainText('true');
    await expect(secondActiveCell).toContainText('false');
    await expect(pendingButton).toHaveCount(0);
    await secondActiveCell.click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Set selected cells (2)' }).click();
    await bulkBooleanEditor.click();
    await page.getByRole('option', { name: 'false', exact: true }).click();
    await bulkBooleanEditor.press('Enter');
    await expect(firstActiveCell).toContainText('false');
    await expect(secondActiveCell).toContainText('false');
    await gridContainer.press(undoShortcut);

    await subTabsFooter.getByRole('tab', { name: 'Overview' }).click();
    await expect(page.getByTestId('data-preview-pagination')).toHaveCount(0);
    await subTabsFooter.getByRole('tab', { name: 'Data' }).click();
    await expect(pagination).toBeVisible();
    await expect(nameCell).toContainText('one');

    await pagination.getByRole('button', { name: 'Next' }).click();
    await expect.poll(() => new URL(page.url()).searchParams.get('previewPage')).toBe('2');
    await expect(pagination.getByRole('button', { name: 'Go to page 2' })).toHaveAttribute('aria-current', 'page');
    await pagination.getByRole('button', { name: 'Previous' }).click();
    await expect.poll(() => new URL(page.url()).searchParams.get('previewPage')).toBeNull();
    await pagination.getByRole('combobox').click();
    await page.getByRole('option', { name: '50', exact: true }).click();
    await expect.poll(() => new URL(page.url()).searchParams.get('previewPageSize')).toBe('50');
    await expect(nameCell).toContainText('one');

    const inspectorPanel = page.getByTestId('cell-inspector-panel');
    await nameCell.click();
    await expect(inspectorPanel).toHaveCount(0);
    await nameCell.click({ button: 'right' });
    await expect(page.getByRole('menuitem', { name: 'Edit cell' })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menu')).toHaveCount(0);
    await nameCell.dblclick();
    const nameCellEditor = nameCell.locator('input');
    await expect(nameCellEditor).toBeFocused();
    await expect
        .poll(() => nameCellEditor.evaluate((input: HTMLInputElement) => input.selectionStart === input.value.length && input.selectionEnd === input.value.length))
        .toBe(true);
    await nameCellEditor.press('Escape');
    await expect(nameCellEditor).toHaveCount(0);
    await page.locator('[data-row-index="0"]').click();
    await expect(inspectorPanel).toHaveCount(0);
    await nameCell.click({ button: 'right' });
    await expect(page.getByRole('menuitem', { name: 'Edit Row' })).toBeVisible();
    await expect(page.getByRole('menuitem', { name: 'View row details' })).toHaveCount(0);
    await page.getByRole('menuitem', { name: 'Edit Row' }).click();
    await expect(inspectorPanel).toBeVisible();
    await expect(inspectorPanel.getByText('Row details', { exact: true })).toBeVisible();
    await expect(inspectorPanel.getByTestId('row-editor-field')).toHaveCount(7);
    await expect(inspectorPanel.getByLabel('Primary key')).toBeVisible();
    await expect(inspectorPanel.getByLabel('id', { exact: true })).toBeDisabled();
    await expect(nameCell).toHaveAttribute('data-active-row', 'true');

    const fieldSearch = inspectorPanel.getByPlaceholder('Filter fields...');
    await fieldSearch.fill('boolean');
    await expect(inspectorPanel.getByTestId('row-editor-field')).toHaveCount(1);
    await expect(inspectorPanel.locator('[data-testid="row-editor-field"][data-column="active"]')).toBeVisible();
    await fieldSearch.clear();
    await inspectorPanel.getByRole('button', { name: 'View JSON' }).click();
    await expect(inspectorPanel.getByRole('button', { name: 'Copy JSON' })).toBeVisible();
    await expect(inspectorPanel.getByRole('textbox')).toHaveCount(0);
    await inspectorPanel.getByRole('button', { name: 'View table' }).click();

    const rowNameInput = inspectorPanel.getByLabel('name', { exact: true });
    await rowNameInput.fill('updated');
    await rowNameInput.press('Enter');
    await expect(nameCell).toContainText('updated');
    await expect(nameCell).toHaveAttribute('data-changed', 'true');
    await expect(nameCell).toHaveClass(/text-orange-700/);
    await expect(page.getByTestId('pending-row-indicator')).toHaveClass(/bg-orange-500/);
    const changesButton = page.getByRole('button', { name: 'Changes (1)', exact: true });
    await expect(changesButton).toHaveClass(/border-orange-500/);
    await expect(changesButton.getByTestId('pending-changes-indicator')).toHaveClass(/bg-orange-500/);

    const secondRowNameCell = page.locator('[data-cell="1@@name"]');
    await secondRowNameCell.click();
    await expect(inspectorPanel.getByLabel('name', { exact: true })).toHaveValue('updated');
    await expect(secondRowNameCell).not.toHaveAttribute('data-active-row', 'true');
    await secondRowNameCell.click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Edit Row' }).click();
    await expect(inspectorPanel.getByLabel('name', { exact: true })).toHaveValue('two');
    await expect(secondRowNameCell).toHaveAttribute('data-active-row', 'true');
    await nameCell.click();
    await expect(inspectorPanel.getByLabel('name', { exact: true })).toHaveValue('two');
    await nameCell.click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Edit Row' }).click();
    await expect(inspectorPanel.getByLabel('name', { exact: true })).toHaveValue('updated');

    const countField = inspectorPanel.locator('[data-testid="row-editor-field"][data-column="count"]');
    await countField.getByLabel('count').fill('11');
    await countField.getByLabel('count').press('Enter');
    await expect(page.locator('[data-cell="0@@count"]')).toContainText('11');
    await expect(page.getByRole('button', { name: 'Changes (2)', exact: true })).toBeVisible();
    await countField.getByRole('button', { name: 'Revert count' }).click();
    await expect(page.locator('[data-cell="0@@count"]')).toContainText('10');

    const activeField = inspectorPanel.locator('[data-testid="row-editor-field"][data-column="active"]');
    await activeField.getByLabel('active').click();
    await page.getByRole('option', { name: 'False', exact: true }).click();
    await activeField.getByLabel('active').press('Enter');
    await expect(page.locator('[data-cell="0@@active"]')).toContainText('false');
    await activeField.getByRole('button', { name: 'Revert active' }).click();

    const dateField = inspectorPanel.locator('[data-testid="row-editor-field"][data-column="created_at"]');
    await dateField.getByLabel('created_at').fill('2026-08-03');
    await dateField.getByLabel('created_at').press('Enter');
    await expect(page.locator('[data-cell="0@@created_at"]')).toContainText('2026-08-03');
    await dateField.getByRole('button', { name: 'Revert created_at' }).click();

    const noteField = inspectorPanel.locator('[data-testid="row-editor-field"][data-column="note"]');
    await noteField.getByRole('button', { name: 'Set NULL' }).click();
    await expect(page.locator('[data-cell="0@@note"]')).toContainText('NULL');
    await noteField.getByRole('button', { name: 'Revert note' }).click();
    await expect(page.locator('[data-cell="0@@note"]')).toContainText('first');
    await expect(inspectorPanel.locator('[data-testid="row-editor-field"][data-column="payload"] pre')).toContainText('"source": "seed"');
    await expect(page.getByRole('button', { name: 'Changes (1)', exact: true })).toBeVisible();

    await nameCell.click();
    await gridContainer.press(undoShortcut);
    await expect(nameCell).toContainText('updated');
    await expect(page.locator('[data-cell="0@@note"]')).toContainText('NULL');
    await expect(page.getByRole('button', { name: 'Changes (2)', exact: true })).toBeVisible();
    await gridContainer.press(redoShortcut);
    await expect(nameCell).toContainText('updated');
    await expect(page.locator('[data-cell="0@@note"]')).toContainText('first');
    await expect(page.getByRole('button', { name: 'Changes (1)', exact: true })).toBeVisible();
    await expect(nameCell).toHaveAttribute('data-changed', 'true');

    const noteCell = page.locator('[data-cell="0@@note"]');
    await noteCell.click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Open Cell Inspector' }).click();
    await expect(inspectorPanel).toBeVisible();
    await expect(inspectorPanel.getByText('Cell inspector', { exact: true })).toBeVisible();
    await expect(inspectorPanel.getByText(/Row 1 · note/)).toBeVisible();
    await expect(page.getByTestId('table-editor-panel')).toHaveCount(0);
    const inspectorBox = await inspectorPanel.boundingBox();
    expect(inspectorBox).not.toBeNull();
    expect(inspectorBox!.y).toBeCloseTo(0, 0);
    expect(inspectorBox!.height).toBeCloseTo(page.viewportSize()!.height, 0);
    await page.evaluate(() => document.documentElement.classList.add('dark'));
    const inspectorSurfaceColors = await page.evaluate(() => {
        const appSidebar = Array.from(document.querySelectorAll<HTMLElement>('[data-sidebar="sidebar"]')).find(element => element.getClientRects().length > 0) ?? null;
        const tableSidebar = document.querySelector<HTMLElement>('[data-testid="sql-console-sidebar-surface"]');
        const tableSurface = document.querySelector<HTMLElement>('[data-testid="vtable-surface"]');
        const inspector = document.querySelector<HTMLElement>('[data-testid="cell-inspector-panel"]');
        const backgroundAlpha = (element: HTMLElement | null) => {
            if (!element) return null;
            const color = getComputedStyle(element).backgroundColor;
            const slashAlpha = color.match(/\/\s*([\d.]+)(%)?\s*\)$/);
            if (slashAlpha) {
                const alpha = Number(slashAlpha[1]);
                return slashAlpha[2] ? alpha / 100 : alpha;
            }
            const rgbaAlpha = color.match(/^rgba\((?:[^,]+,){3}\s*([\d.]+)\s*\)$/);
            return rgbaAlpha ? Number(rgbaAlpha[1]) : 1;
        };

        return {
            appSidebar: appSidebar ? getComputedStyle(appSidebar).backgroundColor : null,
            tableSidebar: tableSidebar ? getComputedStyle(tableSidebar).backgroundColor : null,
            table: tableSurface ? getComputedStyle(tableSurface).backgroundColor : null,
            inspector: inspector ? getComputedStyle(inspector).backgroundColor : null,
            inspectorAlpha: backgroundAlpha(inspector),
        };
    });
    expect(inspectorSurfaceColors.appSidebar).not.toBeNull();
    expect(inspectorSurfaceColors.tableSidebar).toBe(inspectorSurfaceColors.appSidebar);
    expect(inspectorSurfaceColors.table).toBe(inspectorSurfaceColors.appSidebar);
    expect(inspectorSurfaceColors.inspector).toBe(inspectorSurfaceColors.appSidebar);
    expect(inspectorSurfaceColors.inspectorAlpha).toBe(1);
    await page.evaluate(() => document.documentElement.classList.remove('dark'));
    await inspectorPanel.getByRole('button', { name: 'Close' }).click();

    await nameCell.click({ button: 'right' });
    await expect(page.getByRole('menuitem', { name: 'View row details' })).toHaveCount(0);
    await page.getByRole('menuitem', { name: 'Edit Row' }).click();
    await expect(inspectorPanel.getByText('Row details', { exact: true })).toBeVisible();
    await expect(inspectorPanel.getByTestId('inspector-review-changes')).toHaveAccessibleName('Review changes (1)');
    await inspectorPanel.getByRole('button', { name: 'View JSON' }).click();
    await expect(inspectorPanel.getByRole('button', { name: 'Copy JSON' })).toBeVisible();
    await inspectorPanel.getByRole('button', { name: 'Close' }).click();

    await noteCell.click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Set to NULL' }).click();
    await expect(noteCell).toContainText('NULL');
    await expect(noteCell).toHaveAttribute('data-changed', 'true');
    await nameCell.click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Edit Row' }).click();
    await expect(inspectorPanel).toBeVisible();
    await inspectorPanel.getByRole('button', { name: 'Review changes (2)' }).click();
    const editorPanel = page.getByTestId('table-editor-panel');
    await expect(editorPanel).toBeVisible();
    await expect(editorPanel.getByText(/Pending Changes/)).toBeVisible();
    const pendingCards = editorPanel.getByTestId('pending-change-card');
    const nameCard = editorPanel.locator('[data-testid="pending-change-card"][data-column="name"]');
    const noteCard = editorPanel.locator('[data-testid="pending-change-card"][data-column="note"]');
    await expect(pendingCards).toHaveCount(2);
    await expect(nameCard).toContainText('numbers');
    await expect(nameCard).toContainText('id=1');
    await expect(nameCard).toContainText('name');
    await expect(nameCard).toContainText('one');
    await expect(nameCard).toContainText('updated');
    await expect(noteCard).toContainText('numbers');
    await expect(noteCard).toContainText('id=1');
    await expect(noteCard).toContainText('note');
    await expect(noteCard).toContainText('first');
    await expect(noteCard).toContainText('NULL');
    await expect(nameCard.getByTestId('pending-change-card-indicator')).toHaveClass(/bg-orange-500/);
    await expect(page.getByTestId('cell-inspector-panel')).toHaveCount(0);
    await expect(editorPanel.getByRole('tab', { name: /Pending Changes/ })).toHaveCount(0);
    const editorBox = await editorPanel.boundingBox();
    expect(editorBox).not.toBeNull();
    expect(editorBox!.y).toBeCloseTo(inspectorBox!.y, 0);
    expect(editorBox!.height).toBeCloseTo(inspectorBox!.height, 0);
    expect(editorBox!.y).toBeCloseTo(0, 0);
    expect(editorBox!.height).toBeCloseTo(page.viewportSize()!.height, 0);
    await page.evaluate(() => document.documentElement.classList.add('dark'));
    const darkSurfaceColors = await page.evaluate(() => {
        const appSidebar = Array.from(document.querySelectorAll<HTMLElement>('[data-sidebar="sidebar"]')).find(element => element.getClientRects().length > 0) ?? null;
        const tableSidebar = document.querySelector<HTMLElement>('[data-testid="sql-console-sidebar-surface"]');
        const tableSurface = document.querySelector<HTMLElement>('[data-testid="vtable-surface"]');
        const editorPanelElement = document.querySelector<HTMLElement>('[data-testid="table-editor-panel"]');
        const card = document.querySelector<HTMLElement>('[data-testid="pending-change-card"]');
        const backgroundAlpha = (element: HTMLElement | null) => {
            if (!element) return null;
            const color = getComputedStyle(element).backgroundColor;
            const slashAlpha = color.match(/\/\s*([\d.]+)(%)?\s*\)$/);
            if (slashAlpha) {
                const alpha = Number(slashAlpha[1]);
                return slashAlpha[2] ? alpha / 100 : alpha;
            }
            const rgbaAlpha = color.match(/^rgba\((?:[^,]+,){3}\s*([\d.]+)\s*\)$/);
            return rgbaAlpha ? Number(rgbaAlpha[1]) : 1;
        };

        return {
            appSidebar: appSidebar ? getComputedStyle(appSidebar).backgroundColor : null,
            tableSidebar: tableSidebar ? getComputedStyle(tableSidebar).backgroundColor : null,
            table: tableSurface ? getComputedStyle(tableSurface).backgroundColor : null,
            editor: editorPanelElement ? getComputedStyle(editorPanelElement).backgroundColor : null,
            card: card ? getComputedStyle(card).backgroundColor : null,
            editorAlpha: backgroundAlpha(editorPanelElement),
        };
    });
    expect(darkSurfaceColors.appSidebar).not.toBeNull();
    expect(darkSurfaceColors.tableSidebar).toBe(darkSurfaceColors.appSidebar);
    expect(darkSurfaceColors.table).toBe(darkSurfaceColors.appSidebar);
    expect(darkSurfaceColors.editor).not.toBeNull();
    expect(darkSurfaceColors.card).not.toBeNull();
    expect(darkSurfaceColors.editor).toBe(darkSurfaceColors.appSidebar);
    expect(darkSurfaceColors.editorAlpha).toBe(1);
    expect(darkSurfaceColors.card).not.toBe(darkSurfaceColors.editor);
    await page.evaluate(() => document.documentElement.classList.remove('dark'));

    const commitAllButton = editorPanel.getByRole('button', { name: 'Commit All (2)' });
    await expect(editorPanel.getByText('All updates commit atomically.')).toHaveCount(0);
    await commitAllButton.hover();
    await expect(page.getByRole('tooltip')).toHaveText('All updates commit atomically.');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('tooltip')).toHaveCount(0);
    await page.mouse.move(0, 0);
    await editorPanel.getByRole('button', { name: 'Clear all' }).press('Tab');
    await expect(commitAllButton).toBeFocused();
    await expect(page.getByRole('tooltip')).toHaveText('All updates commit atomically.');
    await page.keyboard.press('Escape');

    await nameCard.getByRole('button', { name: 'Jump to cell' }).click();
    await expect(nameCell).toHaveClass(/bg-primary\/10/);
    await noteCard.getByRole('button', { name: 'Revert this cell' }).click();
    await expect(pendingCards).toHaveCount(1);
    await expect(noteCell).not.toHaveAttribute('data-changed', 'true');
    await expect(page.getByRole('button', { name: 'Changes (1)', exact: true })).toBeVisible();
    await nameCell.focus();
    await page.keyboard.press(undoShortcut);
    await expect(pendingCards).toHaveCount(2);
    await expect(noteCell).toHaveAttribute('data-changed', 'true');

    await editorPanel.getByRole('tab', { name: 'SQL' }).click();
    await expect(editorPanel.getByText(/UPDATE "demo"\."numbers"/)).toBeVisible();
    await expect(page.getByText(/IS \?/)).toBeHidden();

    const saveShortcut = process.platform === 'darwin' ? 'Meta+S' : 'Control+S';
    await nameCell.focus();
    await page.evaluate(() => document.documentElement.classList.add('dark'));
    await page.keyboard.press(saveShortcut);
    await expect(page.getByRole('alertdialog')).toBeVisible();
    await expect(page.getByText(/2 fields.*1 UPDATE.*1 rows/i)).toBeVisible();
    const commitSqlPreview = page.getByTestId('commit-sql-preview');
    const commitSqlPreviewStyle = await commitSqlPreview.evaluate(element => {
        const style = getComputedStyle(element);
        return {
            backgroundColor: style.backgroundColor,
            borderWidth: style.borderWidth,
            padding: style.padding,
        };
    });
    expect(commitSqlPreviewStyle).toEqual({
        backgroundColor: 'rgba(0, 0, 0, 0)',
        borderWidth: '0px',
        padding: '0px',
    });
    const alertDialogOverlay = page.locator('[data-slot="alert-dialog-overlay"]');
    await expect.poll(() => alertDialogOverlay.evaluate(element => getComputedStyle(element).backgroundColor)).toContain('0.75');
    await page.getByRole('button', { name: 'Commit now' }).click();
    await expect(page.getByRole('alertdialog')).toBeHidden();
    await page.evaluate(() => document.documentElement.classList.remove('dark'));
    await expect(pendingButton).toHaveCount(0);
    await expect(page.getByTestId('pending-changes-indicator')).toHaveCount(0);
    await expect(page.getByTestId('pending-row-indicator')).toHaveCount(0);
    await expect(nameCell).not.toHaveAttribute('data-changed', 'true');
    await expect(noteCell).not.toHaveAttribute('data-changed', 'true');
    expect(rows[0]).toEqual({ id: 1, name: 'updated', note: null, count: 10, active: true, created_at: '2026-08-01', payload: { source: 'seed' } });

    rejectCommit = true;
    await expect(editorPanel).toHaveCount(0);
    await expect(pendingButton).toHaveCount(0);
    await expect(undoButton).toHaveCount(0);
    await expect(redoButton).toHaveCount(0);
    const conflictCell = page.locator('[data-cell="0@@name"]');
    await conflictCell.dblclick();
    const conflictEditor = conflictCell.locator('input');
    await expect(conflictEditor).toBeVisible();
    await conflictEditor.fill('conflict');
    await conflictEditor.press('Enter');
    await expect(conflictCell).toContainText('conflict');
    await expect(conflictCell).toHaveAttribute('data-changed', 'true');
    await page.getByRole('button', { name: 'Changes (1)', exact: true }).click();
    await page.getByRole('button', { name: 'Commit All (1)' }).click();
    await page.getByRole('button', { name: 'Commit now' }).click();
    await expect(page.getByText('The row changed after it was loaded.')).toBeVisible();
    expect(rows[0]?.name).toBe('updated');
    await page.getByRole('button', { name: 'Cancel' }).click();
    await expect(page.getByRole('button', { name: 'Changes (1)', exact: true })).toBeVisible();
    await expect(conflictCell).toHaveAttribute('data-changed', 'true');
    await editorPanel.getByRole('tab', { name: 'Visual' }).click();
    await expect(editorPanel.getByTestId('pending-change-card')).toHaveCount(1);
    await page.getByRole('button', { name: 'Clear all' }).click();
    await expect(conflictCell).not.toHaveAttribute('data-changed', 'true');
    await expect(page.getByTestId('pending-changes-indicator')).toHaveCount(0);
    await expect(editorPanel).toHaveCount(0);
    await expect(pendingButton).toHaveCount(0);
    await expect(undoButton).toHaveCount(0);
    await expect(redoButton).toHaveCount(0);
    await page.getByRole('button', { name: /Insert select for read_only/i }).click();
    await expect(page.getByText('Read-only', { exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Select row identity' })).toHaveCount(0);
    const readOnlyNameCell = page.locator('[data-cell="0@@name"]');
    await readOnlyNameCell.click();
    await expect(inspectorPanel).toHaveCount(0);
    await readOnlyNameCell.click({ button: 'right' });
    await expect(page.getByRole('menuitem', { name: 'Edit Row' })).toHaveCount(0);
    const disabledPasteItem = page.getByRole('menuitem', { name: 'Paste' });
    await expect(page.getByRole('menuitem', { name: 'Set selected cells (1)' })).toBeDisabled();
    await expect(disabledPasteItem).toBeDisabled();
    await expect(page.getByRole('menuitem', { name: 'Fill down' })).toBeDisabled();
    await expect(page.getByRole('menuitem', { name: 'Set to NULL' })).toBeDisabled();
    await expect(page.getByRole('menuitem', { name: 'Revert this cell' })).toBeDisabled();
    await expect(page.getByRole('menuitem', { name: 'Copy row as JSON' })).toBeVisible();
    await disabledPasteItem.hover();
    await expect(page.getByText('Select one or more scalar columns as the row identity to enable editing.').first()).toBeVisible();
    await page.getByRole('menuitem', { name: 'View row details' }).click();
    await expect(inspectorPanel.getByText('Row details', { exact: true })).toBeVisible();
    await expect(inspectorPanel.getByTestId('inspector-review-changes')).toHaveCount(0);
    await expect(inspectorPanel.getByText('Read-only', { exact: true })).toBeVisible();
    await expect(page.getByRole('menu')).toHaveCount(0);
    await inspectorPanel.getByRole('button', { name: 'Select row identity' }).click();
    await page.getByRole('checkbox').first().click();
    await page.getByRole('button', { name: 'Apply' }).click();
    await expect(page.getByRole('button', { name: 'Row identity: id' })).toBeVisible();
    await expect(page.getByText('Read-only', { exact: true })).toHaveCount(0);
    await inspectorPanel.getByRole('button', { name: 'Close' }).click();
    const identityCell = page.locator('[data-cell="0@@id"]');
    await identityCell.click();
    await expect(inspectorPanel).toHaveCount(0);
    await identityCell.click({ button: 'right' });
    await expect(page.getByRole('menuitem', { name: 'View row details' })).toHaveCount(0);
    await page.getByRole('menuitem', { name: 'Edit Row' }).click();
    await expect(inspectorPanel).toBeVisible();
    await expect(inspectorPanel.getByLabel('id', { exact: true })).toBeDisabled();
    await expect(inspectorPanel.getByText('Row identity columns are read-only.')).toBeVisible();
    await expectAppHealthy(appErrors);
});
