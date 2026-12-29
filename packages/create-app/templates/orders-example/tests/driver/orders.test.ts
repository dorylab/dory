import assert from 'node:assert/strict';
import test from 'node:test';
import { tableMetadataSchema, tableResultSchema } from '@getdory/app-protocol';
import { open } from '../../driver/src/index.ts';
import { setup } from './fixture.ts';

test('aggregate and read stable pages across sessions', async (t) => {
    const source = await setup(t);
    const signal = new AbortController().signal;
    async function read(method: string, args: Record<string, unknown>) {
        const connection = await open(source.config, signal, source.network);
        try {
            return await connection.invoke!({ method, args: { table: 'orders', ...args } }, signal);
        } finally {
            await connection.close();
        }
    }
    const annual = async () => {
        const table = tableResultSchema.parse(await read('monthly', { status: 'valid' }));
        assert.equal(table.scope, 'complete');
        return table.rows.reduce((total, row) => total + Number(row.amount), 0);
    };
    assert.equal(await annual(), 144000);
    const month = '2025-01';
    const first = tableResultSchema.parse(await read('stores', { month }));
    assert.equal(first.rows.length, 50);
    const doryPage = { version: first.version, cursor: first.page?.nextCursor };
    const second = tableResultSchema.parse(await read('stores', { month, doryPage }));
    assert.equal(second.page?.offset, 50);
    await assert.rejects(read('stores', { month: '2025-02', doryPage }), /CURSOR_EXPIRED/);
    source.changeJanuary();
    await assert.rejects(read('stores', { month, doryPage }), /CURSOR_EXPIRED/);
    assert.equal(await annual(), 144020);
    source.addDiscount();
    const metadata = tableMetadataSchema.parse(await read('describeMetadata', {}));
    assert.equal(metadata.columns.at(-1)?.name, 'discount_amount');
});
