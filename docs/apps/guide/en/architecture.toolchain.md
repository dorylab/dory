# Toolchain specification

The Kit selects the toolchain using `backend.language` in `dory.config.json`. Only `typescript` is registered. Any other language fails with `UNSUPPORTED_BACKEND_LANGUAGE`.

The adapter detects prerequisites, checks sources, generates a portable contract, builds an artifact and lists watched files. Zod schemas run inside the isolated engine. The output is a restricted JSON Schema 2020-12 contract with `contractVersion: 1`. Keep large integers as explicit strings. Future compilers can produce this same contract and generated frontend types.

[architecture.runtime](architecture.runtime.md) · [backend.generated](backend.generated.md) · [backend.contracts](backend.contracts.md)
