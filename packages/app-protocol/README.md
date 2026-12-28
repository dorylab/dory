# @getdory/app-protocol

<!-- app-docs -->
[English](https://getdory.dev/docs/apps/manifest) · [简体中文](https://getdory.dev/zh/docs/apps/manifest) · [日本語](https://getdory.dev/ja/docs/apps/manifest) · [Español](https://getdory.dev/es/docs/apps/manifest)
<!-- /app-docs -->

Runtime schemas, types and driver contracts for Dory App APIs v1 and v2. Import `defineDriver` from `@getdory/app-protocol/driver` to share the connection lifecycle and validate operations. See the [data source guide](https://getdory.dev/docs/apps/datasource). Validate a released schema 2 manifest before loading code. Use `@getdory/app-protocol/core` for environment-neutral types. Use the browser SDK for calls from a page.

```ts
import { manifestSchema, localizedViewTitle } from '@getdory/app-protocol';
import input from './release/dory.manifest.json' with { type: 'json' };

const manifest = manifestSchema.parse(input);
for (const page of manifest.workspace.views) {
    if ('path' in page) console.log(localizedViewTitle(page, 'ja'));
}
```

Declare one app type, `connection` or `datasource`. The driver protocol has a separate version. Run `dory-app docs permissions` to review the session checks.
