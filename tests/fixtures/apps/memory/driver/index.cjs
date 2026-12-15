const { basename } = require('node:path');

const fields = [
    { name: 'id', type: 'string', nullable: false },
    { name: 'subject', type: 'string', nullable: true },
    { name: 'pinned', type: 'boolean', nullable: false },
];
const names = fields.map(column => column.name);

function capabilities() {
    return { capabilities: ['catalog.list', 'schema.read', 'data.scan'], methods: ['countPinned'] };
}

async function test({ directory }, signal) {
    signal?.throwIfAborted();
    if (!directory || !basename(directory)) throw new Error('Choose a named directory');
}

async function open({ directory }, signal) {
    await test({ directory }, signal);
    const source = basename(directory);
    const rows = Array.from({ length: 123 }, (_, index) => ({
        id: `${source}-${index + 1}`,
        subject: index % 11 ? `Note ${index + 1}` : null,
        pinned: index % 5 === 0,
    }));

    let closed = false;
    function check(signal, table = 'notes') {
        signal?.throwIfAborted();
        if (closed) throw new Error('Connection closed');
        if (table !== 'notes') throw new Error('Unknown table');
    }

    return {
        capabilities,
        listTables(_, signal) {
            check(signal);
            return ['notes'];
        },
        describeTable({ table }, signal) {
            check(signal, table);
            return fields;
        },
        scan({ table, columns = names, offset = 0, limit = 50 }, signal) {
            check(signal, table);
            if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 200) throw new Error('Invalid page');
            if (!Array.isArray(columns) || columns.some(name => !names.includes(name))) throw new Error('Unknown column');
            const page = rows.slice(offset, offset + limit).map(row => Object.fromEntries(columns.map(name => [name, row[name]])));
            const nextOffset = offset + page.length;
            return { rows: page, nextOffset, hasMore: nextOffset < rows.length, total: rows.length };
        },
        invoke({ method, args }, signal) {
            check(signal, args?.table);
            if (method !== 'countPinned') throw new Error('Unknown method');
            return rows.filter(row => row.pinned).length;
        },
        close() {
            closed = true;
        },
    };
}

module.exports = { hello: () => ({ protocolVersion: 1, ...capabilities() }), test, open };
