import { realpathSync } from 'node:fs';
import { beforeAll, expect, test } from 'vitest';
import { resolveProjectManifest } from '@getdory/app-protocol';
import { compileBackend, runBackend } from '@getdory/app-kit/testing';
import source from '../../dory.manifest.json';
import { expected, input, method, operation } from './scenario';

const manifest = resolveProjectManifest(source);
let bundle: Awaited<ReturnType<typeof compileBackend>>;
beforeAll(async () => {
    bundle = await compileBackend(realpathSync('.'), manifest, true);
}, 20_000);

function invoke(payload: Record<string, unknown>, viewId = manifest.workspace.defaultView) {
    if (!bundle) throw new Error('Missing backend');
    return runBackend({
        bundle,
        manifest,
        call: { method, viewId, input: payload, stream: false },
        connection: { id: 'test', name: 'Sample', driverId: manifest.type === 'datasource' ? manifest.driver.id : 'duckdb' },
        operation,
        mock: true,
    });
}

test('the isolated handler returns the expected sample result', async () => {
    await expect(invoke(input)).resolves.toEqual(expected);
});

test('the contract rejects unknown properties', async () => {
    await expect(invoke({ ...input, extra: true })).rejects.toThrow('INVALID_INPUT');
});

test('another view cannot invoke this method', async () => {
    await expect(invoke(input, 'restricted')).rejects.toThrow('FORBIDDEN');
});
