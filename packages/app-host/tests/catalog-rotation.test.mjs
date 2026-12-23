import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import test from 'node:test';
import { decodeCatalog, decodeInstalledCatalog, readMediaProof, serverCatalogTrust } from '../src/manager/catalog.ts';

test('v4 uses the matching media channel for both requests', async () => {
    const urls = [];
    await readMediaProof(async url => {
        urls.push(url);
        return new Response('fixture');
    }, 'https://example.org/catalog-v4.json');
    assert.deepEqual(urls, ['https://example.org/catalog-media-v4.json', 'https://example.org/catalog-media-v4.json.sig']);
});

test('custom catalogs still require their own key for installed proofs', () => {
    const pair = generateKeyPairSync('ed25519');
    const trust = { url: 'https://example.org/catalog-v4.json', publicKey: pair.publicKey.export({ format: 'pem', type: 'spki' }).toString() };
    const raw = Buffer.from(JSON.stringify({ schemaVersion: 2, revision: 5, apps: [] }));
    const proof = { data: raw.toString('base64'), signature: sign(null, raw, pair.privateKey).toString('base64') };
    assert.deepEqual(decodeInstalledCatalog(proof, trust), decodeCatalog(proof, trust));
    const different = generateKeyPairSync('ed25519').privateKey;
    proof.signature = sign(null, raw, different).toString('base64');
    assert.throws(() => decodeInstalledCatalog(proof, trust), /VERIFICATION_FAILED/);
    assert.throws(() => decodeCatalog(proof, trust), /VERIFICATION_FAILED/);
});

test('only unconfigured macOS development servers default to the signed v4 catalog', () => {
    const empty = { url: '', publicKey: '' };
    const dev = serverCatalogTrust(empty, true);
    assert.match(dev.url, /catalog-v4\.json$/);
    assert.match(dev.publicKey, /BEGIN PUBLIC KEY/);
    const production = serverCatalogTrust(empty, false);
    assert.match(production.url, /catalog-v3\.json$/);
    assert.equal(production.publicKey, '');
    const custom = { url: 'https://example.test/catalog.json', publicKey: '' };
    assert.deepEqual(serverCatalogTrust(custom, true), custom);
    assert.deepEqual(serverCatalogTrust({ ...empty, publicKey: 'custom' }, true), { ...production, publicKey: 'custom' });
});
