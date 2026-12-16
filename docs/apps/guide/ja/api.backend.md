# backend · 呼び出しとストリーム

フロントエンド SDK と共有契約の型のみを使います。

次の独立したページは `blank --backend typescript` の挨拶を呼び出します。DoryProvider を利用中なら `useDory<BackendMethods>()` を使って既存の接続を再利用します。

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

`invoke` は Promise を返します。第 3 引数に `signal`、`timeoutMs`、`onProgress` を指定できます。`stream` は `signal` と `timeoutMs` を受けて非同期イテラブルを返します。取り消しや権限変更による拒否を処理します。

関連ガイド · [api.app](api.app.md) · [backend.contracts](backend.contracts.md) · [backend.streaming](backend.streaming.md)
