import { strict as assert } from 'node:assert';
import { evaluateGuest } from '../../app-kit/src/runtime/vm.mjs';

export async function probe() {
    const started = Date.now();
    const chunks = [];
    const data = await evaluateGuest(
        `
        globalThis.privateValue = 77;
        async function* rows(){
            const rows = await send("read", []);
            yield rows.length;
            yield rows[0].length;
        }
        for await (const value of rows()) await send("chunk", [value]);
        return [typeof process, typeof require, typeof fetch, typeof WebSocket, typeof WebAssembly, typeof std, typeof os];
    `,
        async (name, args) => {
            await new Promise(resolve => setTimeout(resolve, 1));
            if (name === 'read') return Array(200).fill('x'.repeat(19000));
            chunks.push(args[0]);
        },
    );
    assert.deepEqual(data, Array(7).fill('undefined'));
    assert.deepEqual(chunks, [200, 19000]);
    assert.equal(await evaluateGuest('return typeof globalThis.privateValue'), 'undefined');
    await assert.rejects(evaluateGuest('for (;;) {}', undefined, 80), /BACKEND_TIMEOUT/);
    await assert.rejects(evaluateGuest('return new ArrayBuffer(100000000)'), /BACKEND_EXECUTION/);
    return { platform: process.platform, arch: process.arch, elapsedMs: Date.now() - started, chunks, isolated: true, interrupted: true, memoryBounded: true };
}
