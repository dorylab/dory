import assert from 'node:assert/strict';
import test from 'node:test';
import {
    resolvePreview,
    vectorPoints,
    vectorStats,
    decodeBytes,
    type DisplayMode,
} from '../../app/(app)/[organization]/[connectionId]/sql-console/components/result-table/vtable/renderers/model';

function resolve(value: unknown, databaseType = '', mode: DisplayMode = 'auto', name = 'value') {
    return resolvePreview({ value, column: { name, databaseType }, mode });
}

test('uses schema and finite values to distinguish vectors from ordinary arrays', () => {
    for (const type of ['FLOAT[3]', 'DOUBLE[3]', 'vector(3)', 'halfvec(3)']) assert.equal(resolve('[3,4,0]', type).kind, 'vector');
    assert.equal(resolve([1, 2, 3]).kind, 'json');
    assert.equal(resolve([1, 2, 3], '', 'vector').kind, 'vector');
    assert.equal(resolve([1, Infinity], 'vector', 'vector').kind, 'raw');
    assert.equal(resolve([1, 2], 'vector', 'json').kind, 'json');
    assert.equal(resolve([1, 2], '', 'auto', 'text_embedding').kind, 'vector');
    assert.equal(resolve(new Float32Array([1, 2])).kind, 'vector');
    assert.equal(resolve(Array(768).fill(0.25)).kind, 'vector');
    assert.deepEqual(vectorStats([3, 4, 0]), { min: 0, max: 4, norm: 5, mean: 7 / 3 });
    assert.equal(vectorPoints(Array(768).fill(0), 0, 0, 64, 20).split(' ').length, 64);
});

test('identifies media and preserves bytes from typed base64 and binary values', () => {
    for (const [hex, kind] of [
        ['89504e470d0a1a0a', 'image'],
        ['ffd8ff123456789012', 'image'],
        ['524946460000000057415645', 'audio'],
        ['00000018667479706d703432', 'video'],
        ['1a45dfa300000000', 'video'],
        ['0089ff5c00', 'binary'],
    ]) {
        const bytes = Buffer.from(hex, 'hex');
        for (const value of [bytes, bytes.toString('base64')]) {
            const file = resolve(value, 'blob');
            assert.equal(file.kind, kind);
            assert.ok('source' in file && 'data' in file.source);
            assert.equal(file.source.size, bytes.byteLength);
            assert.deepEqual(Buffer.from(decodeBytes(file.source.data)), bytes);
        }
    }
    assert.equal(resolve('data:image/png;base64,iVBORw0KGgo=').kind, 'image');
    assert.equal(resolve('iVBORw0KGgo=').kind, 'image');
    assert.equal(resolve('iVBORw0KGgo=', '', 'binary').kind, 'binary');
    assert.equal(resolve('aGVsbG8gd29ybGQ=').kind, 'raw');
    assert.equal(resolve('data:image/png;base64,???').kind, 'raw');
    assert.equal(resolve('not base64', 'BLOB').kind, 'raw');
});

test('only recognizes intentional media links and content', () => {
    assert.equal(resolve('https://cdn.invalid/video.mp4?token=123').kind, 'video');
    assert.equal(resolve('https://cdn.invalid/no-ext', '', 'image').kind, 'image');
    for (const url of ['javascript:alert(1)', 'file:///private.jpg', 'https://host.invalid/path', 'data:text/html;base64,SGVsbG8=']) assert.equal(resolve(url).kind, 'raw');
    assert.equal(resolve('# Title\nBody').kind, 'markdown');
    assert.equal(resolve('**bold**').kind, 'markdown');
    assert.equal(resolve('plain', '', 'markdown').kind, 'markdown');
    assert.equal(resolve('{"foo":[1]}', 'STRUCT(x INTEGER)').kind, 'json');
    for (const value of [null, undefined, '{oops', 'not **bold', 42, 'hello']) assert.equal(resolve(value).kind, 'raw');
    assert.equal(resolve('{"foo":1}', 'JSON', 'raw').kind, 'raw');
});

test('VARIANT dispatches by value and preserves scalar spelling and manual overrides', () => {
    for (const type of ['VARIANT', 'Variant(String, UInt64, Array(Float32))', 'Nullable(Variant(String, Date))']) {
        assert.equal(resolve({ id: 1 }, type).kind, 'json');
        assert.equal(resolve('[1,2]', type).kind, 'json');
        assert.equal(resolve(Array(32).fill(0.25), type).kind, 'vector');
        assert.equal(resolve('"# Heading"', type).kind, 'markdown');
        assert.equal(resolve('data:application/octet-stream;base64,iVBORw0KGgo=', type).kind, 'image');
        assert.equal(resolve('"https://example.org/song.wav"', type).kind, 'audio');
        assert.deepEqual(resolve('"123"', type), { kind: 'variant', text: '123', scalarType: 'STRING' });
        assert.deepEqual(resolve('9876543210123456789', type), { kind: 'variant', text: '9876543210123456789', scalarType: 'NUMBER' });
        assert.deepEqual(resolve(false, type), { kind: 'variant', text: 'false', scalarType: 'BOOLEAN' });
        assert.deepEqual(resolve(null, type), { kind: 'variant', text: 'NULL', scalarType: 'NULL' });
        assert.equal(resolve('{"a":1}', type, 'raw').kind, 'raw');
        assert.equal(resolve('[wrong', type).kind, 'raw');
    }
    assert.equal(resolve('{"x":1}', 'VARCHAR', 'variant').kind, 'json');
});
