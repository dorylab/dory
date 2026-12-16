# Dory App UI

<!-- app-docs -->
[English](https://getdory.dev/docs/apps/theme) · [简体中文](https://getdory.dev/zh/docs/apps/theme) · [日本語](https://getdory.dev/ja/docs/apps/theme) · [Español](https://getdory.dev/es/docs/apps/theme)
<!-- /app-docs -->

Wrap the app once in `DoryProvider` from `@getdory/app-ui`. Import `@getdory/app-ui/styles.css` in your entry module. The provider opens one SDK session, follows the host's theme and clears its query cache on disposal.

```tsx
import { AppPage, DataTable, useDoryContext, useViewQuery } from '@getdory/app-ui';

export default function App() {
    const { connectionName } = useDoryContext();
    const result = useViewQuery({ range: '15m', limit: 50 });
    return (
        <AppPage title={connectionName}>
            <DataTable rows={result.rows} loading={result.loading} error={result.error} retry={result.refresh} />
        </AppPage>
    );
}
```

`useViewQuery` is for connection apps with `schema.read` and `data.read`. It queries the first available view unless passed a `viewId`. Use a preset (`15m`, `1h`, `24h`, `7d`) or an explicit `{ from, to }` range in Unix milliseconds. Use `useDory()` for the typed SDK, including data source calls like `dory.data.scan()`.

Also available are `Toolbar`, `Button`, `Input`, `Select`, `Loading`, `EmptyState` and `ErrorState`. `DataTable` accepts an ordered `columns` array with per-cell render functions. Theme tokens come from Dory at runtime.

Use `useAppLocale()` under `DoryProvider` for Intl formatting. Pass matching `en`, `zh`, `ja` and `es` dictionaries to `useMessages()`. Run `dory-app docs i18n` for an example.

Keep `DoryProvider` in `frontend/src/main.tsx` outside the editable App component. In the sample preview change language and theme, edit a React component and verify state is preserved.
