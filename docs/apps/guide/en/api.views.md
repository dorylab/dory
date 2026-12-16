# views · Named views

Connection apps use `schema.read` for `list()`. Each result includes `name`, `config`, `id` and `version`. Editors with `views.manage` can `create({name, config})`, `update(view)` and `remove({id, version})`.

```ts
import { createDoryApp } from '@getdory/app-sdk';

const dory = await createDoryApp();
try {
    await dory.app.ready();
    const ctx = await dory.app.getContext();
    if (ctx.appType === 'connection' && ctx.capabilities.includes('schema.read')) {
        const views = await dory.views.list();
        console.log(views.map(({ name, version }) => ({ name, version })));
    }
} catch (error) {
    console.error(error instanceof Error ? error.message : 'SDK_ERROR');
} finally {
    dory.app.dispose();
}
```

On a version conflict reload before editing. Removal deletes shared configuration and its personal states, leaving source tables intact.

See also · [api.storage](api.storage.md) · [connection](connection.md)
