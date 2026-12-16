# Runtime specification

The host selects an approved runtime and ABI from the released manifest. Currently only `javascript` ABI 1 is accepted. QuickJS runs in a separate process and creates fresh memory for each invocation. Unknown ABIs fail before activation.

The Kit emits `backend/index.js` up to 4 MiB and `backend/contract.json` up to 1 MiB. A digest covers file bytes, paths, runtime, ABI and normalized contract. Development mocks affect the development revision only. Python, Rust and Go are design targets for future adapters. No interpreter is installed from an app.

[architecture.capabilities](architecture.capabilities.md) · [backend.runtime](backend.runtime.md) · [backend.packaging](backend.packaging.md)
