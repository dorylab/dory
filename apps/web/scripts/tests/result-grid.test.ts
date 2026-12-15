import assert from 'node:assert/strict';
import test from 'node:test';

import { DeferredCell, hasDeferredCells, rawCellValue, readGridRows, resolveRow } from '../../lib/client/result-grid';

test('only server metadata creates lazy cells and row copy resolves exact base64 without changing the grid', async t => {
    const bytes = Buffer.alloc(300001, '1234');
    const info = { column: 'a&b', ordinal: 9, binary: true, bytes: bytes.length, prefix: bytes.subarray(0, 36).toString('base64') };
    const json = { info, url: 'https://media.invalid' };
    assert.equal(hasDeferredCells([{ json }]), false);
    const requests: string[] = [];
    t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
        requests.push(url);
        if (url === '/api/actions/execute') {
            assert.equal(JSON.parse(String(init.body)).input.deferLargeCells, true);
            return Response.json({ ok: true, data: { resultSetId: 'saved', rows: [{ json, 'a&b': null }], deferredCells: [{ ...info, row: 0 }] } });
        }
        return new Response(bytes, { headers: { 'content-type': 'application/octet-stream' } });
    });
    const { rows } = await readGridRows({ resultSetId: 'saved' });
    assert.equal(requests.length, 1);
    assert.equal(hasDeferredCells(rows), true);
    const copied = await resolveRow(rows[0]!);
    assert.deepEqual(copied.json, json);
    assert.equal(copied['a&b'], bytes.toString('base64'));
    assert.equal(rawCellValue(bytes), bytes.toString('base64'));
    assert.ok(rows[0]!['a&b'] instanceof DeferredCell);
    assert.deepEqual(requests, ['/api/actions/execute', '/api/result-set-cell?resultSetId=saved&column=a%26b&ordinal=9']);
});

test('rejects partial downloads instead of copying corrupt data', async t => {
    t.mock.method(globalThis, 'fetch', async () => new Response('abc', { headers: { 'content-type': 'application/octet-stream' } }));
    const cell = new DeferredCell('saved', { column: 'file', ordinal: 0, bytes: 90000, prefix: '', binary: true });
    await assert.rejects(cell.read(), /Incomplete cell/);
});
