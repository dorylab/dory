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

Other controls include `Toolbar`, `Button`, `Input`, `Textarea`, `Select`, `Dialog`, `Loading`, `Progress`, `EmptyState` and `ErrorState`. Pass `<option>` children and `onValueChange` to `Select`. The single-select menu and dialogs use host theme tokens. Use `<Loading inline />` inside a toolbar. The spinner appears after 300 ms by default. `DataTable` accepts an ordered `columns` array with per-cell render functions. Theme tokens come from Dory at runtime.

Use `useAppLocale()` under `DoryProvider` for Intl formatting. Pass matching `en`, `zh`, `ja` and `es` dictionaries to `useMessages()`. Run `dory-app docs i18n` for an example.

Keep `DoryProvider` in `frontend/src/main.tsx` outside the editable App component. In the sample preview change language and theme, edit a React component and verify state is preserved.

## Theme, typography and scaling

The provider updates `data-theme` on the frame root. The SDK updates its CSS variables without reloading the frame. The stylesheet includes the host's local Geist, Geist Mono and Inter files and supplies defaults for standalone previews. Portaled dialogs and menus share the same variables.

- Use `--primary` and `--primary-foreground` for actions, `--ring` for focus and `--accent` for highlighted items. Navigation uses `--sidebar-foreground`, `--sidebar-accent`, `--sidebar-accent-foreground` and `--sidebar-ring`. Use `--chart-1` through `--chart-5` for data series.
- Use `--font-sans` for UI and `--font-mono` for code. The host's `--app-font-size` sets the root size. Use `--text-sm` with `--text-sm--line-height` for controls and `--text-xs` with `--text-xs--line-height` for compact tables.
- Use `--font-weight-medium`, `--font-weight-semibold`, `--spacing`, `--control-spacing` and `--radius-md` for custom controls. Set shadows with a fallback such as `var(--app-shadow, 0 1px 2px #0001)` so the mono theme can suppress them.
- For code editors, apply `--editor-font-family`, `--editor-font-size` and `--editor-line-height`. Custom font families use locally installed fonts.

`ModelSelect` wraps the themed `Select` with `models`, optional `purpose`, `dimensions` and `placeholder` props. Use `value` and `onValueChange` with the opaque model ID. The selector disables known dimension mismatches. Verify model compatibility with the vector column before running a query.
