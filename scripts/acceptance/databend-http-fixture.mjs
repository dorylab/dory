import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';

const schema = names => names.map(name => ({ name, type: 'String' }));
const columns = ['table_schema', 'table_name', 'table_type'];
const contents = [
    ['default', 'acceptance_orders', 'BASE TABLE'],
    ['default', 'order_summary', 'VIEW'],
    ['information_schema', 'tables', 'VIEW'],
];

// A loopback substitute for the Databend HTTP endpoint. The host, driver,
// signed package installation and UI run through their ordinary boundaries.
export async function startDatabendFixture() {
    const username = 'dory_test';
    const password = randomUUID();
    const authorization = 'Basic ' + Buffer.from(username + ':' + password).toString('base64');
    const observed = new Set();

    function query({ sql, session }) {
        if (session?.settings?.format_null_as_str !== '0') throw Error('Missing format_null_as_str=0');
        if (sql === "SELECT 1, CAST(NULL AS Nullable(String)), 'NULL'") {
            observed.add('null');
            return {
                schema: [
                    { name: 'one', type: 'UInt8' },
                    { name: 'sql_null', type: 'Nullable(String)' },
                    { name: 'literal', type: 'String' },
                ],
                data: [['1', null, 'NULL']],
            };
        }
        if (sql === 'SELECT version(), current_role(), current_database()') {
            observed.add('info');
            return { schema: schema(['version', 'role', 'database']), data: [['acceptance', 'fixture_role', 'default']] };
        }
        if (sql === 'SHOW DATABASES') {
            observed.add('databases');
            return { schema: schema(['name']), data: [['default'], ['information_schema']] };
        }
        if (sql === 'SELECT name FROM system.tables WHERE catalog = CURRENT_CATALOG() AND database = CURRENT_DATABASE() ORDER BY name') {
            observed.add('catalog:' + session.database);
            return { schema: schema(['name']), data: contents.filter(([database]) => database === session.database).map(([, name]) => [name]) };
        }
        if (session.database === 'information_schema' && sql === 'DESCRIBE TABLE "tables"') {
            observed.add('describe');
            return { schema: schema(['Field', 'Type', 'Null']), data: columns.map(name => [name, 'String', 'NO']) };
        }
        const scan = /^SELECT \* FROM "tables" LIMIT (\d+) OFFSET (\d+)$/.exec(sql);
        if (session.database === 'information_schema' && scan) {
            observed.add('scan');
            const offset = Number(scan[2]);
            return { schema: schema(columns), data: contents.slice(offset, offset + Number(scan[1])) };
        }
        if (sql === "SELECT 'databend-ui-pass' AS verified") {
            observed.add('execute');
            return { schema: schema(['verified']), data: [['databend-ui-pass']] };
        }
        throw Error('Unexpected fixture SQL: ' + sql);
    }

    const server = createServer(async (request, response) => {
        response.setHeader('Content-Type', 'application/json');
        if (request.headers.authorization !== authorization) {
            response.writeHead(401).end();
            return;
        }
        if (/^\/v1\/query\/[a-f\d-]+\/final$/.test(request.url) && ['POST', 'GET'].includes(request.method)) {
            observed.add('final');
            response.end('{}');
            return;
        }
        if (request.url !== '/v1/query' || request.method !== 'POST') {
            response.writeHead(404).end();
            return;
        }
        const id = randomUUID();
        const final = '/v1/query/' + id + '/final';
        try {
            const chunks = [];
            for await (const chunk of request) chunks.push(chunk);
            const result = query(JSON.parse(Buffer.concat(chunks).toString('utf8')));
            response.end(JSON.stringify({ id, state: 'Succeeded', ...result, next_uri: final, final_uri: final }));
        } catch (error) {
            console.error(error.message);
            response.end(JSON.stringify({ id, state: 'Failed', error: { code: 1001, message: error.message }, final_uri: final }));
        }
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    return {
        handler: server.listeners('request')[0],
        endpoint: 'http://127.0.0.1:' + server.address().port,
        username,
        password,
        verify() {
            for (const operation of ['info', 'null', 'databases', 'catalog:default', 'catalog:information_schema', 'describe', 'scan', 'execute', 'final'])
                assert.ok(observed.has(operation), 'Expected Databend request: ' + operation);
        },
        close: () => new Promise(resolve => server.close(resolve)),
    };
}
