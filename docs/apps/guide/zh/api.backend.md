# backend · 调用与流式返回

使用前端 SDK 并仅导入共享契约的类型。

以下独立页面入口调用 `blank --backend typescript` 模板的问候方法。已有 DoryProvider 时直接使用 `useDory<BackendMethods>()`，避免重复连接。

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

`invoke` 返回 Promise，第三个参数可指定 `signal`、`timeoutMs` 或 `onProgress`。`stream` 接受 `signal` 和 `timeoutMs`，返回异步可迭代对象。处理用户取消或权限变化导致的拒绝。

相关文档 · [api.app](api.app.md) · [backend.contracts](backend.contracts.md) · [backend.streaming](backend.streaming.md)
