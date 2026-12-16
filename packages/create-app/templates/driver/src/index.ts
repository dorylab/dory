import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { AppDriver, DriverConnection, Features } from '@getdory/app-protocol';

const features: Features = { capabilities: ['catalog.list', 'schema.read', 'data.scan'], methods: ['countPinned'] };
const columns = [
    { name: 'id', type: 'INTEGER' },
    { name: 'title', type: 'TEXT' },
    { name: 'owner', type: 'TEXT' },
    { name: 'pinned', type: 'BOOLEAN' },
];

function records(input: unknown): Record<string, unknown>[] {
    if (!Array.isArray(input) || input.some((row) => !row || typeof row !== 'object' || typeof row.title !== 'string')) {
        throw new Error('Invalid notes.json');
    }
    return input;
}

export const hello: AppDriver['hello'] = () => ({ protocolVersion: 1, ...features });

export const test: AppDriver['test'] = async ({ directory }, signal) => {
    records(JSON.parse(await readFile(join(directory, 'notes.json'), { encoding: 'utf8', signal })));
};

export const open: AppDriver['open'] = async ({ directory }, signal): Promise<DriverConnection> => {
    const notes = records(JSON.parse(await readFile(join(directory, 'notes.json'), { encoding: 'utf8', signal })));
    const tables = new Map([
        ['notes', notes],
        ['pinned', notes.filter((row) => row.pinned)],
    ]);
    function select(name: string) {
        const rows = tables.get(name);
        if (!rows) throw new Error('Unknown table');
        return rows;
    }
    return {
        capabilities: () => features,
        listTables: () => [...tables.keys()],
        describeTable({ table }) {
            select(table);
            return columns;
        },
        scan({ table, columns: requested, offset, limit }, signal) {
            signal.throwIfAborted();
            const all = select(table);
            const names = requested ?? columns.map((field) => field.name);
            if (names.some((name) => !columns.some((field) => field.name === name))) throw new Error('Unknown column');
            const rows = all.slice(offset, offset + limit).map((row) => Object.fromEntries(names.map((name) => [name, row[name]])));
            const nextOffset = offset + rows.length;
            return { rows, nextOffset, total: all.length, hasMore: nextOffset < all.length };
        },
        invoke({ method }, signal) {
            signal.throwIfAborted();
            if (method !== 'countPinned') throw new Error('Unknown method');
            return select('pinned').length;
        },
        close: () => tables.clear(),
    };
};
