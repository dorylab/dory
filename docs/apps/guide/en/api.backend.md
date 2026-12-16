# backend · Invoke and stream

Use the frontend SDK with a type-only import of the shared contract.

Here is an isolated page entry for the `blank --backend typescript` greeting. With DoryProvider use `useDory<BackendMethods>()` instead of opening another channel.

```ts
import { createDoryApp } from '@getdory/app-sdk';
import type { BackendMethods } from '@dory/generated';

const client = await createDoryApp<BackendMethods>();
try {
    await client.app.ready();
    const context = await client.app.getContext();
    if (context.backend?.methods.includes('greet')) {
        console.log(await client.backend.invoke('greet', { greeting: 'Dory' }));
    }
} catch (error) {
    console.error(error instanceof Error ? error.message : 'BACKEND_EXECUTION');
} finally {
    client.app.dispose();
}
```

`invoke` returns a promise. Pass `signal`, `timeoutMs` or `onProgress` in the third argument. `stream` accepts `signal` and `timeoutMs` and returns an async iterable. Handle a rejected call if the user cancels or access changes.

See also · [api.app](api.app.md) · [backend.contracts](backend.contracts.md) · [backend.streaming](backend.streaming.md)
