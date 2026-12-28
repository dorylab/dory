# @getdory/app-sdk

<!-- app-docs -->
[English](https://getdory.dev/docs/apps/api-app) · [简体中文](https://getdory.dev/zh/docs/apps/api-app) · [日本語](https://getdory.dev/ja/docs/apps/api-app) · [Español](https://getdory.dev/es/docs/apps/api-app)
<!-- /app-docs -->

Use the browser client inside a Dory App frame. For a driver without a custom page, use `@getdory/app-protocol/driver` and the host Explorer. The SDK supports both connection extensions and data sources. React projects can use `DoryProvider` from `@getdory/app-ui` to manage the client lifetime.

```ts
import { createDoryApp } from '@getdory/app-sdk';

const dory = await createDoryApp();
await dory.app.ready();
const { capabilities, locale } = await dory.app.getContext();
console.log(capabilities, locale);
window.addEventListener('pagehide', () => dory.app.dispose(), { once: true });
```

Run `npm run --silent docs -- api.data --locale en` in a generated project for typed queries and permission checks. Start a sample host with `npm run preview`.

For data source apps, declare built-in views in `workspace.views`. The host returns their authorized IDs in `availableBuiltinViews`, in sidebar order. Standalone preview returns an empty array. Older hosts may omit the field.

```ts
const { availableBuiltinViews } = await dory.app.getContext();
if (availableBuiltinViews?.includes('dory.sql-console')) {
    await dory.workspace.openView({ view: 'dory.sql-console', params: { table, version } });
}
```

For a backend call, run `npm run generate`, import `BackendMethods` as a type from `@dory/generated` and use `createDoryApp<BackendMethods>()`. Inside DoryProvider, use `useDory<BackendMethods>()` to reuse the open channel.

## Live theme

The SDK applies `AppContext.themeTokens` to the frame's root element and keeps them current through `app.onThemeChange`. A change of font size, palette, layout scale or editor typography can trigger the event even when light or dark mode stays the same. The SDK restores original inline values when a token disappears or the client is disposed.

Use `THEME_TOKEN_NAMES` to inspect the public list. The SDK accepts literal colors, lengths, line heights, weights and font family lists. It rejects CSS references, functions in font names and remote font sources. Use local fallbacks when an older host or standalone preview omits tokens. Import `@getdory/app-ui/styles.css` to include the same local Geist, Geist Mono and Inter faces as Dory.

## AI permissions

Check `(await dory.app.getContext()).backend?.ai` for the current page's declared AI capabilities. Call `dory.ai.openSettings()` to open native provider settings. Before running inference, await `dory.ai.authorize(input, { signal })` and stop if it returns false. The authorization input contains the model ID and revision, text, table and version, plus either `purpose: "embedding"` and `column`, or `purpose: "rerank"`, `fields` and `candidateK`. The host checks permissions again at execution. Only the app backend can call `ctx.ai` methods.
