import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { DataTable, DoryProvider, useDory } from '../dist/index.js';

const render = (component, props) => renderToStaticMarkup(createElement(component, props));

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
