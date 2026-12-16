# @getdory/app-sdk

<!-- app-docs -->
[English](https://getdory.dev/docs/apps/api-app) · [简体中文](https://getdory.dev/zh/docs/apps/api-app) · [日本語](https://getdory.dev/ja/docs/apps/api-app) · [Español](https://getdory.dev/es/docs/apps/api-app)
<!-- /app-docs -->

Use the browser client inside a Dory App API v1 frame. The SDK supports both connection extensions and data sources. React projects can use `DoryProvider` from `@getdory/app-ui` to manage the client lifetime.

```ts
import { createDoryApp } from '@getdory/app-sdk';

const dory = await createDoryApp();
await dory.app.ready();
const { capabilities, locale } = await dory.app.getContext();
console.log(capabilities, locale);
window.addEventListener('pagehide', () => dory.app.dispose(), { once: true });
```

Run `npm run --silent docs -- api.data --locale en` in a generated project for typed queries and permission checks. Start a sample host with `npm run preview`.

For a backend call, run `npm run generate`, import `BackendMethods` as a type from `@dory/generated` and use `createDoryApp<BackendMethods>()`. Inside DoryProvider, use `useDory<BackendMethods>()` to reuse the open channel.
