import { issue } from './i18n.mjs';

// For SDKs that ship their platform binding as an optional npm dependency,
// make *only* the reviewed binding mandatory in a disposable staging lock.
// Do not change the developer's lockfile or fetch an unpinned platform binary.
export function driverInstallSpec(source, lock, target = process.platform + '-' + process.arch) {
    const bindings = source.dory?.nativeBindings;
    if (bindings === undefined) return { pkg: source, lock, flags: [] };
    if (!bindings || typeof bindings !== 'object' || Array.isArray(bindings) || !Object.hasOwn(bindings, target)) throw issue('UNSUPPORTED_RUNNER');
    const name = bindings[target];
    const fail = () => {
        throw issue('INVALID_FILE', 'driver/package-lock.json');
    };
    if (typeof name !== 'string' || !/^(?:@[a-z0-9][a-z0-9_.-]*\/)?[a-z0-9][a-z0-9_.-]*$/.test(name)) fail();
    const binding = lock.packages?.['node_modules/' + name];
    if (!binding?.integrity || binding.link || !binding.version || !lock.packages['']?.dependencies) fail();
    const parent = Object.keys(source.dependencies ?? {}).some(dep => lock.packages['node_modules/' + dep]?.optionalDependencies?.[name] === binding.version);
    if (!parent) fail();
    const pkg = structuredClone(source);
    const staging = structuredClone(lock);
    pkg.dependencies[name] = binding.version;
    staging.packages[''].dependencies[name] = binding.version;
    delete staging.packages['node_modules/' + name].optional;
    return { pkg, lock: staging, flags: ['--omit=optional'] };
}
