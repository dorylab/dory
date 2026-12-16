// Test the public driver protocol from the actual Kit output, with no test-only
// method bundled in the independent Studio release.
const driver = require('./driver/index.cjs');

process.parentPort.on('message', async ({ data: directory }) => {
    const signal = AbortSignal.timeout(15000);
    try {
        const session = await driver.open({ directory }, signal);
        try {
            const table = 'products';
            const tables = await session.listTables({}, signal);
            const { rows } = await session.scan({ table, columns: ['id', 'name'], offset: 0, limit: 50 }, signal);
            const history = await session.invoke({ method: 'listVersions', args: { table } }, signal);
            process.parentPort.postMessage({ result: { tables, rows, versions: history.map(entry => entry.version) } });
        } finally {
            await session.close();
        }
    } catch (error) {
        process.parentPort.postMessage({ error: String(error) });
    }
});
