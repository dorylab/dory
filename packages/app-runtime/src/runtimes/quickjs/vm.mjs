import variant from '@jitl/quickjs-singlefile-cjs-release-sync';
import { newQuickJSWASMModuleFromVariant } from 'quickjs-emscripten-core';

// Only JSON values cross the guest boundary. No Node objects or functions are exposed.
export async function evaluateGuest(code, dispatch, timeout = 30000, measure) {
    const wasm = await newQuickJSWASMModuleFromVariant(variant.default ?? variant);
    const runtime = wasm.newRuntime();
    const deadline = Date.now() + timeout;
    runtime.setMemoryLimit(64 * 1024 * 1024);
    runtime.setMaxStackSize(512 * 1024);
    runtime.setInterruptHandler(() => Date.now() > deadline);
    const vm = runtime.newContext();
    function check(result) {
        if (result.error) {
            result.error.dispose();
            throw Error(Date.now() >= deadline ? 'BACKEND_TIMEOUT' : 'BACKEND_EXECUTION');
        }
        return result.value;
    }
    function run(source) {
        const handle = check(vm.evalCode(source));
        try {
            return vm.typeof(handle) === 'string' ? vm.getString(handle) : undefined;
        } finally {
            handle.dispose();
        }
    }
    try {
        run(`
            const messages = [];
            const callbacks = new Map();
            let next = 0;
            function send(method, args) {
                return new Promise((resolve, reject) => {
                    const id = ++next;
                    messages.push({ id, method, args });
                    callbacks.set(id, {resolve, reject});
                });
            }
            function reply(id, json) {
                const callback = callbacks.get(id);
                callbacks.delete(id);
                const {value, error} = JSON.parse(json);
                if (error) callback.reject(new Error(error));
                else callback.resolve(value);
            }
            (async () => {
                ${code}
            })().then(value => messages.push({done:true, value}), () => messages.push({failed:true}));
            void 0
        `);
        for (;;) {
            if (Date.now() > deadline) throw Error('BACKEND_TIMEOUT');
            const jobs = check(runtime.executePendingJobs(128));
            const json = run('JSON.stringify(messages.shift())');
            if (!json) {
                if (jobs === 0) throw Error('BACKEND_STALLED');
                continue;
            }
            if (Buffer.byteLength(json) > 4 * 1024 * 1024 + 2048) throw Error('MESSAGE_TOO_LARGE');
            const item = JSON.parse(json);
            if (item.failed) throw Error('BACKEND_EXECUTION');
            if (item.done) {
                if (measure) {
                    const handle = runtime.computeMemoryUsage();
                    try {
                        measure(vm.dump(handle).memory_used_size);
                    } finally {
                        handle.dispose();
                    }
                }
                return item.value;
            }
            if (!Number.isSafeInteger(item.id) || typeof item.method !== 'string' || !Array.isArray(item.args)) throw Error('INVALID_REQUEST');
            const value = await dispatch(item.method, item.args);
            const response = JSON.stringify({ value });
            if (Buffer.byteLength(response) > 4 * 1024 * 1024 + 1024) throw Error('MESSAGE_TOO_LARGE');
            run('reply(' + item.id + ',' + JSON.stringify(response) + ')');
        }
    } finally {
        vm.dispose();
        runtime.dispose();
    }
}
