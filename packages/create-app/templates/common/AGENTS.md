# Dory app conventions

- Use Node.js 24, npm, strict TypeScript, React and Vite. Keep the SDK provider in `src/main.tsx` and export a React component from `src/App.tsx` for Fast Refresh.
- Use the public `@getdory/app-sdk`, `@getdory/app-protocol` and `@getdory/app-ui` packages. Avoid Dory source imports, direct database credentials, SQL strings, Node APIs in UI code, and direct IPC or window messaging.
- Keep the manifest on Dory App API v1. Request minimum permissions. Respect the actual grants in `useDoryContext()`. Use scoped storage for preferences. Cancel stale requests with AbortSignal.
- Use the host's theme variables and app UI components. Verify empty, error and loading states, keyboard focus and both themes. Never include passwords, tokens or user data in errors, fixtures or logs.
- For a data source, keep runtime dependencies and the native driver in `driver/`. Respect the CLI-selected directory, read-only access and cancellation. Do not expose local paths to the UI.
- Run `npm test`, `npm run check`, `npm run build` and `npm run package`. Inspect artifacts in `dist/` before review. Never put private keys, secrets or development runtimes in a release.
