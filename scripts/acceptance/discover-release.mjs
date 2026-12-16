// Verify the publisher's release before adding it to a combined, locally signed test catalog.
import assert from 'node:assert/strict';
import { createHash, verify } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';

export async function readDiscoverRelease(directory, arch, platform = 'linux', keyPath = process.env.DORY_DISCOVER_TEST_PUBLIC_KEY) {
    assert.ok(keyPath, 'Set DORY_DISCOVER_TEST_PUBLIC_KEY to the public key file for both signed Discover releases');
    const catalog = join(directory, 'catalog.json');
    const bytes = await readFile(catalog);
    const signature = Buffer.from(await readFile(catalog + '.sig', 'utf8'), 'base64');
    assert.ok(verify(null, bytes, await readFile(keyPath), signature), 'Invalid release signature');
    const entry = JSON.parse(bytes).apps.find(item => item.id === 'dory.discover' && item.platform === platform && item.arch === arch);
    assert.equal(entry?.apiVersion, 1);
    assert.equal(entry.type, 'connection');
    assert.equal(entry.backend?.runtime, 'javascript');
    assert.deepEqual([...entry.permissions].sort(), ['data.aggregate', 'data.read', 'schema.read', 'views.manage', 'workspace.openSqlConsole']);
    assert.deepEqual([...entry.target.drivers].sort(), ['clickhouse', 'doris', 'duckdb', 'starrocks']);
    const asset = await readFile(join(directory, basename(new URL(entry.url).pathname)));
    assert.equal(createHash('sha256').update(asset).digest('hex'), entry.sha256);
    return entry;
}
