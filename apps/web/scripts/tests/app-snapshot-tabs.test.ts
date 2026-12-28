import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createStore } from 'jotai/vanilla';
import { createSnapshotBinding, defaultSql, type Draft, type QueryTab } from '../../lib/apps/snapshot-tabs';
import { pluginResultDownload } from '../../lib/apps/sql-result-download';
import { normalizeSqlConsoleResultSnapshot } from '../../lib/client/sql-console-result-snapshot';
import { sqlSourceResult } from '../../lib/apps/sql-source';

const products = { table: 'products', version: 1 };
const connectionId = 'app_example';
const tab: QueryTab = { tabId: 'a', userId: 'driver', connectionId, tabType: 'sql', content: 'SELECT * FROM products', sources: [products] };
const draft: Draft = { id: 'a', tabs: [tab], filter: '', history: [] };

test('new tabs inherit pins while saved queries restore their own scope and title', () => {
    const store = createStore();
    const binding = createSnapshotBinding(draft, connectionId, products, store);
    const joined = [products, { table: 'order"lines', version: 5 }];
    binding.bind('a', joined);
    assert.deepEqual(binding.newTab('a'), { sources: joined, tabName: 'products · v1 +1', content: defaultSql('products') });
    assert.equal(defaultSql('order"lines'), 'SELECT *\nFROM "order""lines"\nLIMIT 100');
    const saved = { sources: [{ table: 'products', version: 2 }], tabName: 'Latest', content: 'SELECT count(*) FROM products' };
    const second = { ...tab, tabId: 'b', ...binding.newTab('a', saved), nameEdited: true };
    store.set(binding.tabsAtom, old => ({ [connectionId]: [...old[connectionId], second] }));
    store.set(binding.activeAtom, { [connectionId]: 'b' });
    assert.deepEqual(binding.pinned('a'), joined);
    assert.deepEqual(binding.pinned('b'), saved.sources);
    binding.bind('b', [{ table: 'products' }]);
    assert.deepEqual(binding.pinned('b'), []);
    assert.equal(store.get(binding.tabsAtom)[connectionId][1].tabName, 'Latest');
    store.set(binding.tabsAtom, { [connectionId]: [second] });
    assert.deepEqual(binding.pinned('a'), []);
    assert.deepEqual(createSnapshotBinding(draft, connectionId, products, store).pinned('a'), [products]);
});

test('navigation restores finished native inline results but never an abandoned running session', () => {
    const input = { sessionId: 'plugin:run', tabId: 'a', connectionId, database: null, sqlText: tab.content, startedAt: Date.now() };
    const output = normalizeSqlConsoleResultSnapshot(sqlSourceResult(input, { columns: [{ name: 'id', type: 'INT' }], rows: [[1]], truncated: false }));
    assert.ok(output);
    const running = { ...output, session: { ...output.session, sessionId: 'plugin:unfinished', status: 'running' as const } };
    const binding = createSnapshotBinding(
        {
            ...draft,
            tabs: [
                { ...tab, output },
                { ...tab, tabId: 'b', output: running },
            ],
        },
        connectionId,
        products,
        createStore(),
    );
    assert.deepEqual(binding.sessions, { a: 'plugin:run' });
    assert.deepEqual(binding.results, { 'plugin:run': output });
});

test('plugin downloads keep column order and snapshot versions, and escape CSV cells', () => {
    const result = { columns: ['id', 'a,b', 'text'], rows: [{ text: '=formula', id: -2, 'a,b': '"line"\n2' }], sources: [products], ms: 5, more: true };
    const json = pluginResultDownload('json', result);
    assert.equal(json.filename, 'query-results.json');
    assert.deepEqual(JSON.parse(json.content), { ...result, rows: [[-2, '"line"\n2', '=formula']] });
    const csv = pluginResultDownload('csv', result);
    assert.equal(csv.filename, 'query-results.csv');
    assert.equal(csv.content, 'id,"a,b",text\r\n-2,"""line""\n2",\'=formula');
});
