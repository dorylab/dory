import type { QueryExecutePayload } from '../../../apps/web/lib/client/sql-console-query-stream';
import { attachmentMediaType } from '../../../apps/web/lib/chat-context/attachments';
import { openDataSources } from './navigation';
import { expect, type Page, type Route } from '@playwright/test';

type ConnectionRecord = {
    connection: {
        id: string;
        type: 'clickhouse';
        engine: string;
        name: string;
        description: string | null;
        host: string;
        port: number;
        httpPort: number | null;
        database: string | null;
        options: string;
        status: 'Connected';
        configVersion: number;
        createdAt: string;
        updatedAt: string;
        deletedAt: null;
        lastUsedAt: null;
        lastCheckStatus: 'ok';
        lastCheckAt: string;
        lastCheckLatencyMs: number;
        lastCheckError: null;
        environment: string;
        tags: string;
    };
    identities: Array<{
        id: string;
        name: string;
        username: string;
        role: null;
        isDefault: true;
        database: null;
        enabled: true;
        status: 'active';
    }>;
    ssh: null;
};

type MockWorkbenchOptions = {
    initialConnections?: ConnectionRecord[];
    mockSqlConsole?: boolean;
};

const createWorkbenchConnection = ({
    id = 'conn-1',
    name = 'E2E ClickHouse',
    host = 'localhost',
    port = 8123,
    username = 'default',
}: {
    id?: string;
    name?: string;
    host?: string;
    port?: number;
    username?: string;
} = {}): ConnectionRecord => {
    const now = new Date().toISOString();

    return {
        connection: {
            id,
            type: 'clickhouse',
            engine: 'clickhouse',
            name,
            description: null,
            host,
            port: 9000,
            httpPort: port,
            database: null,
            options: '{"ssl":false,"useSSL":false,"protocol":"http","httpPort":8123}',
            status: 'Connected',
            configVersion: 1,
            createdAt: now,
            updatedAt: now,
            deletedAt: null,
            lastUsedAt: null,
            lastCheckStatus: 'ok',
            lastCheckAt: now,
            lastCheckLatencyMs: 12,
            lastCheckError: null,
            environment: 'local',
            tags: '',
        },
        identities: [
            {
                id: 'identity-1',
                name: username,
                username,
                role: null,
                isDefault: true,
                database: null,
                enabled: true,
                status: 'active',
            },
        ],
        ssh: null,
    };
};

const json = async (route: Route, body: unknown, status = 200) => {
    await route.fulfill({
        status,
        contentType: 'application/json',
        body: JSON.stringify(body),
    });
};

async function collectOpenConsoleDiagnostics(page: Page) {
    return page
        .evaluate(() => {
            const cards = Array.from(document.querySelectorAll('[data-testid="connection-card"]')).map(card => ({
                text: card.textContent?.replace(/\s+/g, ' ').trim() ?? '',
                connectionId: card.getAttribute('data-connection-id'),
            }));

            return {
                href: window.location.href,
                title: document.title,
                currentConnectionLocalStorage: window.localStorage.getItem('currentConnection'),
                cards,
            };
        })
        .catch(e => ({
            evaluationError: e instanceof Error ? e.message : String(e),
        }));
}

export async function mockWorkbenchApis(page: Page, options: MockWorkbenchOptions = {}) {
    await page.route('**/api/ai/availability**', route => route.fulfill({ json: { status: 'ready', canManage: true } }));
    await page.route('**/api/chat/attachments', async route => {
        const filename = decodeURIComponent(route.request().headers()['x-dory-filename']);
        const bytes = route.request().postDataBuffer()!;
        const id = crypto.randomUUID();
        return route.fulfill({
            json: { file: { type: 'file', filename, mediaType: attachmentMediaType(filename), byteSize: bytes.length, url: `/api/chat/attachments/${id}` } },
        });
    });
    if (!options.mockSqlConsole) return;
    const connections: ConnectionRecord[] = [...(options.initialConnections ?? [])];
    const sessions = new Map<string, QueryExecutePayload>();
    const tabs = new Map<string, unknown>();

    const columns = [
        { columnName: 'number', columnType: 'UInt8' },
        { columnName: 'label', columnType: 'String' },
    ];
    await page.route('**/api/actions/execute', async route => {
        const { actionId, input } = route.request().postDataJSON();
        const respond = (data: unknown) => json(route, { ok: true, actionId, data });
        switch (actionId) {
            case 'connection.test':
                return respond({ success: true, version: '24.8.1' });
            case 'connection.list':
                return respond({ connections });
            case 'connection.get':
                return respond(connections.find(c => c.connection.id === input.connectionId));
            case 'connection.connect':
                return respond({ connectionId: input.connectionId, identityId: connections[0]?.identities[0]?.id, status: 'Connected' });
            case 'connection.create': {
                const { connection, identities } = input.payload;
                const created = createWorkbenchConnection({ name: connection.name, host: connection.host, username: identities[0].username, port: connection.httpPort });
                connections.unshift(created);
                return respond(created);
            }
            case 'schema.listDatabases':
                return respond({ databases: [{ label: 'demo', value: 'demo' }] });
            case 'schema.listSchemas':
                return respond([{ label: 'default', value: 'default' }]);
            case 'schema.listTables':
                return respond({ tables: [{ label: 'numbers', value: 'default.numbers', schema: 'default' }] });
            case 'schema.listViews':
                return respond({ views: [] });
            case 'schema.listFunctions':
                return respond({ functions: [] });
            case 'schema.listMaterializedViews':
                return respond({ materializedViews: [] });
            case 'schema.get':
                return respond({ ok: true, schema: { 'default.numbers': columns } });
            case 'schema.describeTable':
                return respond({ columns });
            case 'table.getProperties':
                return respond({ properties: { engine: 'MergeTree', totalRows: 1, primaryKey: 'number' } });
            case 'table.getStats':
                return respond({ stats: { rowCount: 1, partitions: [], partitionCount: 0, partCount: 0, activeMutations: [] } });
            case 'table.preview':
                return respond({
                    queryResultSets: [{ columns: columns.map(c => ({ name: c.columnName, type: c.columnType })), totalRows: 1, unfilteredTotalRows: 1 }],
                    results: [[{ number: 1, label: 'One' }]],
                });
            case 'tab.list':
                return respond([...tabs.values()]);
            case 'tab.save':
                tabs.set(input.tabId, input.state);
                return respond(input.state);
            case 'tab.delete':
                tabs.delete(input.tabId);
                return respond({});
            case 'savedQuery.listFolders':
                return respond([]);
            case 'savedQuery.list':
                return respond({ savedQueries: [] });
            case 'query.resultSets.list':
                return respond({ resultSets: sessions.get(input.sessionId)?.queryResultSets ?? [] });
            case 'query.session.get':
                return respond(sessions.get(input.sessionId)?.session ?? null);
            case 'ai.tabTitle':
                return respond({ title: 'SELECT 1' });
            default:
                return route.fallback();
        }
    });
    await page.route('**/api/sql-console/query/stream', async route => {
        const { input, currentConnectionId } = route.request().postDataJSON();
        const sqlText = input.sql.trim();
        const now = new Date().toISOString();
        const failed = /from\s+missing_table|syntax_error|select\s+from/i.test(sqlText);
        const common: QueryExecutePayload['session'] = {
            sessionId: input.sessionId,
            sqlText,
            status: failed ? 'error' : 'success',
            errorMessage: failed ? 'Syntax error near FROM' : null,
            startedAt: now,
            finishedAt: now,
            durationMs: 5,
        };
        const payload: QueryExecutePayload = {
            session: { ...common, tabId: input.tabId, connectionId: currentConnectionId, resultSetCount: 1, source: 'sql-console' },
            queryResultSets: [
                {
                    ...common,
                    setIndex: 0,
                    resultSetId: 'result-' + input.sessionId,
                    dataAvailability: 'full',
                    previewRowCount: failed ? 0 : 1,
                    sqlOp: 'SELECT',
                    title: failed ? 'SELECT' : 'SELECT 1',
                    columns: failed ? null : [{ name: 'value', type: 'UInt8' }],
                    rowCount: failed ? 0 : 1,
                    errorCode: failed ? 'SYNTAX_ERROR' : null,
                },
            ],
            results: [failed ? [] : [{ value: 1 }]],
            meta: { totalSets: 1 },
        };
        sessions.set(input.sessionId, payload);
        await route.fulfill({ contentType: 'application/x-ndjson', body: JSON.stringify({ type: 'session-finished', payload }) + '\n' });
    });
}

export async function openMockConnectionConsole(page: Page, connection: ConnectionRecord = createWorkbenchConnection(), options: { requireInteractiveReady?: boolean } = {}) {
    await page.goto('/');
    await openDataSources(page);

    const match = page.url().match(/\/([^/]+)\/connections$/);
    const organizationId = match?.[1];
    if (!organizationId) {
        throw new Error(`Failed to resolve organization id from URL: ${page.url()}`);
    }

    const actualTargetPath = `/${organizationId}/${connection.connection.id}/sql-console`;
    const targetPath = new RegExp(`/${organizationId}/${connection.connection.id}/sql-console$`);
    const connectionCard = page.getByTestId('connection-card').filter({ hasText: connection.connection.name }).first();

    try {
        await expect(connectionCard).toBeVisible();
        await connectionCard.click();
        const navigatedFromCard = await page
            .waitForURL(targetPath, { timeout: 5000 })
            .then(() => true)
            .catch(() => false);

        if (!navigatedFromCard) {
            await page.goto(actualTargetPath, { waitUntil: 'commit' });
            await expect(page).toHaveURL(targetPath);
        }

        if (options.requireInteractiveReady !== false) {
            await expect(page.getByRole('button', { name: /New Console/i })).toBeEnabled();
        }
    } catch (error) {
        const diagnostics = await collectOpenConsoleDiagnostics(page);

        console.error('[workbench helper] failed to open SQL console', {
            currentUrl: page.url(),
            targetPath: actualTargetPath,
            connectionId: connection.connection.id,
            connectionName: connection.connection.name,
            diagnostics,
        });

        throw error;
    }
}

export async function setSqlEditorValue(page: Page, sql: string) {
    await page.waitForFunction(() => typeof window.__DORY_E2E_MONACO__?.setValue === 'function');
    await page.evaluate(value => {
        const editor = window.__DORY_E2E_MONACO__!;
        editor.setValue(value);
        const lines = value.split('\n');
        const line = lines.length;
        const column = lines[line - 1].length + 1;
        editor.setSelection({ startLineNumber: line, endLineNumber: line, startColumn: column, endColumn: column });
    }, sql);
}

export { createWorkbenchConnection };
