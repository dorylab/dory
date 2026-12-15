// Loaded as a utilityProcess entry point only by app-native-smoke.mjs.
const { probe } = require('./driver/index.cjs');

process.parentPort.on('message', async ({ data: directory }) => {
    try {
        process.parentPort.postMessage({ result: await probe(directory) });
    } catch (error) {
        process.parentPort.postMessage({ error: String(error) });
    }
});
