# Architecture

A static page runs in a sandboxed frame. The SDK exchanges typed messages with its host over a MessageChannel. The host validates session, user, connection and permissions before each operation.

Browser preview uses a local CLI host and fixtures. Desktop can authorize a temporary view. Reviewed builds run in Desktop or supported Web/Docker hosts. Dispose the old client when the frame closes.

See also · [types](types.md) · [development](development.md) · [packaging](packaging.md)
