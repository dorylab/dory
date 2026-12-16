# catalog · Metadata

A data source uses `catalog.list` for table names and `schema.read` for columns. On existing connections readers describe the source of a configured view. Empty arrays are valid.

```ts
import { createDoryApp } from '@getdory/app-sdk';

const dory = await createDoryApp();
try {
    await dory.app.ready();
    const ctx = await dory.app.getContext();
    if (ctx.appType === 'datasource') {
        const [name] = await dory.catalog.listTables();
        if (name) console.log(await dory.catalog.describeTable(name));
    } else {
        const [view] = await dory.views.list();
        if (view) console.log(await dory.catalog.describeTable(view.config.source));
    }
} catch (error) {
    console.error(error instanceof Error ? error.message : 'SDK_ERROR');
} finally {
    dory.app.dispose();
}
```

Editors with `views.manage` can call `listDatabases()` and `listTables({database, schema})`. `preview({database, schema, table})` returns sample records and also requires `data.read`.

See also · [api.data](api.data.md) · [api.views](api.views.md)
