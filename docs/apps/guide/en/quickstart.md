# Your first App

Use Node.js 24+ and npm in a fresh directory. Before npm publication replace the first command with `node /path/to/kit/create.mjs my-events --template event-explorer --yes`. The portable kit serves six Dory packages locally. Other dependencies may need the network.

Use `remote-driver` for a server (API v2) or `directory-driver` for files (API v1). Both open Dory Explorer directly without a frontend project. [datasource](datasource.md)

```bash
npx @getdory/create-app@latest my-events --template event-explorer --locale en --yes
cd my-events
npm run preview -- --locale en
```

Open the printed address. Filter the sample events and switch languages. Change a heading in the React component and save. Keep the CLI running while using the preview. In a second terminal run `npm test` and `npm run check`. Stop with Ctrl+C.

See also · [development](development.md) · [testing](testing.md) · [packaging](packaging.md) · [backend](backend.md)
