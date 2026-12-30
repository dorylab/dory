import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { Button, DataTable, DoryProvider, Input, Loading, Select, useDory } from '../dist/index.js';

const render = (component, props) => renderToStaticMarkup(createElement(component, props));

test('isolated frames can load every bundled font without access to the host or network', async () => {
    const sheet = new URL('../styles.css', import.meta.url);
    const css = await readFile(sheet, 'utf8');
    const sources = [...css.matchAll(/url\(['"]?([^'")]+)['"]?\)/g)].map(match => match[1]);
    assert.ok(sources.length > 0);
    for (const source of sources) {
        assert.match(source, /^\.\/fonts\/[\w-]+\.woff2$/);
        const font = await readFile(new URL(source, sheet));
        assert.equal(font.toString('ascii', 0, 4), 'wOF2');
        assert.equal(font.readUInt32BE(8), font.byteLength);
    }
});

test('SDK hooks require the provider and children wait for the host', () => {
    const child = () => {
        useDory();
        return 'loaded';
    };
    assert.throws(() => render(child), /DoryProvider/);
    assert.match(render(DoryProvider, { children: createElement(child) }), /Connecting to Dory/);
});

test('table distinguishes pending, empty, failed and populated states', () => {
    assert.match(render(DataTable, { rows: [], loading: true }), /role="status"/);
    assert.match(render(DataTable, { rows: [] }), /No rows/);
    const failure = render(DataTable, { rows: [], loading: true, error: Error('Denied'), retry() {} });
    assert.match(failure, /role="alert"/);
    assert.match(failure, /Try again/);
    const table = render(DataTable, {
        rows: [{ value: { id: 15555555555555555555n }, blob: new Uint8Array(4), title: '<script>' }],
        columns: [{ key: 'blob' }, { key: 'title', title: 'Name' }, { key: 'value' }],
    });
    assert.match(table, /4 bytes/);
    assert.match(table, /15555555555555555555/);
    assert.match(table, /&lt;script&gt;/);
    assert.ok(table.indexOf('blob') < table.indexOf('Name'));
});

test('the same locale controls developer messages, built-in copy and regional variants', async () => {
    const { LocaleContext, appLocale } = await import('../dist/i18n.js');
    const { useMessages, useAppLocale, Loading } = await import('../dist/index.js');
    function Example() {
        const { title } = useMessages({ en: { title: 'Time' }, zh: { title: '时间' }, ja: { title: '時刻' }, es: { title: 'Hora' } });
        return useAppLocale() + ' ' + title;
    }
    for (const [tag, heading, loading, retry] of [
        ['JA_jp', 'ja 時刻', '読み込み中', '再試行'],
        ['zh-CN', 'zh 时间', '加载中', '重试'],
        ['es-MX', 'es Hora', 'Cargando', 'Reintentar'],
        ['fr', 'en Time', 'Loading', 'Try again'],
    ]) {
        const localize = (component, props) => render(LocaleContext.Provider, { value: appLocale(tag), children: createElement(component, props) });
        assert.equal(localize(Example), heading);
        assert.ok(localize(Loading).includes(loading));
        assert.ok(localize(DataTable, { rows: [], error: Error('FORBIDDEN'), retry() {} }).includes(retry));
    }
});

test('single-select control uses the Dory trigger and retains the raw form value', () => {
    const html = render(Select, {
        name: 'field',
        value: '',
        'aria-label': 'Field',
        children: [createElement('option', { key: 'any', value: '' }, 'Any'), createElement('option', { key: 'id', value: 'id' }, 'ID')],
    });
    assert.match(html, /role="combobox"/);
    assert.match(html, /data-slot="select-trigger"/);
    assert.match(html, /aria-label="Field"/);
    assert.match(html, />Any<\/span>/);
    assert.match(html, /<select[^>]*hidden[^>]*name="field"/);
    assert.match(html, /<option value="" selected="">Any/);
});

test('uncontrolled selects resolve grouped labels before opening and keep native list boxes', () => {
    const children = createElement('optgroup', { label: 'Reports' }, createElement('option', { value: 7, label: 'Weekly' }, 'Week'));
    const html = render(Select, { defaultValue: 7, children });
    assert.match(html, />Weekly<\/span>/);
    for (const props of [{ multiple: true }, { size: 3 }]) {
        const list = render(Select, { ...props, children });
        assert.match(list, /^<select /);
        assert.doesNotMatch(list, /hidden|combobox/);
    }
});

test('compact themed controls expose loading and checkbox state', () => {
    assert.match(render(Button, { size: 'sm', variant: 'outline' }), /data-variant="outline"/);
    assert.match(render(Input, { type: 'checkbox' }), /dory-checkbox/);
    assert.match(render(Loading, { inline: true, delay: 0 }), /dory-loading-inline.*data-visible="true"/);
    assert.match(render(Loading), /data-visible="false"/);
});

test('model selector filters by purpose and refuses incompatible vector dimensions', async () => {
    const { ModelSelect } = await import('../dist/index.js');
    const embedding = { purpose: 'embedding', name: 'Words', provider: 'Preview', id: 'words', dimensions: 64 };
    const html = render(ModelSelect, {
        models: [embedding, { ...embedding, id: 'large', dimensions: 128 }, { ...embedding, purpose: 'rerank', id: 'rank' }],
        purpose: 'embedding',
        name: 'model',
        value: 'words',
        dimensions: 64,
        placeholder: 'Choose',
    });
    assert.match(html, /data-slot="select-trigger"/);
    assert.match(html, /value="words" selected="">Preview · Words · 64D/);
    assert.match(html, /value="large" disabled=""/);
    assert.doesNotMatch(html, /value="rank"/);
    const missing = render(ModelSelect, { models: [], value: 'removed-model-id' });
    assert.doesNotMatch(missing, />removed-model-id</);
});

test('workspace navigation, sorting and pagination expose accessible states', async () => {
    const { NavigationItem, Pagination } = await import('../dist/index.js');
    assert.match(render(NavigationItem, { 'aria-pressed': true, children: 'History' }), /aria-pressed="true"/);
    const html = render(DataTable, { label: 'Results', rows: [{ rank: 2, title: 'Title' }], sort: { key: 'rank', desc: true }, onSort() {} });
    assert.match(html, /aria-label="Results"/);
    assert.match(html, /aria-sort="descending"/);
    assert.match(html, /aria-sort="none"/);
    const footer = render(Pagination, { page: 1, pageSize: 10, total: 14, onPageChange() {}, previousLabel: 'Previous', nextLabel: 'Next' });
    assert.match(footer, /11–14/);
    assert.match(footer, /aria-label="Next" disabled/);
});
