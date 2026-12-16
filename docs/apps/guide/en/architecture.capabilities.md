# Capability protocol

Send a method name and a JSON value matching `input`. The host binds the current app, page, connection, user and organization. It validates nested operations and rechecks the session before delivery.

Use `ctx.data.query` with a named view, or `ctx.data.scan` with the active driver. For a stream, consume progress and chunks in order until the validated result. Cancel with `AbortController`. Treat errors and revoked access as terminal. Retrying a write needs its own idempotency policy.

[backend.permissions](backend.permissions.md) · [backend.streaming](backend.streaming.md) · [backend.queries](backend.queries.md)
