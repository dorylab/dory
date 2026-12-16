import assert from 'node:assert/strict';
import test from 'node:test';
import { driverInstallSpec } from '../src/native-bindings.mjs';

const name = '@test/binary-linux-arm64';
const source = { dependencies: { sdk: '1.0.0' }, dory: { nativeBindings: { 'linux-arm64': name } } };
const lock = {
    packages: {
        '': { dependencies: { sdk: '1.0.0' } },
        'node_modules/sdk': { optionalDependencies: { [name]: '1.0.0' } },
        ['node_modules/' + name]: { optional: true, integrity: 'sha512-test', version: '1.0.0' },
    },
};
test('promotes the locked runner binding only in the staging install', () => {
    const result = driverInstallSpec(source, lock, 'linux-arm64');
    assert.equal(result.pkg.dependencies[name], '1.0.0');
    assert.equal(result.lock.packages[''].dependencies[name], '1.0.0');
    assert.equal(result.lock.packages['node_modules/' + name].optional, undefined);
    assert.deepEqual(result.flags, ['--omit=optional']);
    assert.equal(lock.packages['node_modules/' + name].optional, true);
    assert.ok(!Object.hasOwn(source.dependencies, name));
    assert.deepEqual(driverInstallSpec({ dependencies: source.dependencies }, lock).flags, []);
});
test('rejects absent, linked or mismatched native bindings before installing anything', () => {
    assert.throws(() => driverInstallSpec(source, lock, 'linux-x64'), { code: 'UNSUPPORTED_RUNNER' });
    for (const bad of [{ version: '2.0.0' }, { link: true }, { integrity: '' }]) {
        const invalid = structuredClone(lock);
        Object.assign(invalid.packages['node_modules/' + name], bad);
        assert.throws(() => driverInstallSpec(source, invalid, 'linux-arm64'), { code: 'INVALID_FILE' });
    }
});
