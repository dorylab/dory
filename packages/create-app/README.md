# Create a Dory app

<!-- app-docs -->
[English](https://getdory.dev/docs/apps/quickstart) · [简体中文](https://getdory.dev/zh/docs/apps/quickstart) · [日本語](https://getdory.dev/ja/docs/apps/quickstart) · [Español](https://getdory.dev/es/docs/apps/quickstart)
<!-- /app-docs -->

Use Node.js 24 or newer and npm. A Dory source checkout is unnecessary.

```sh
npx @getdory/create-app@latest my-first-app --template event-explorer --yes
cd my-first-app
npm run dev
```

Choose **Run in Dory** in Dory Desktop on Apple Silicon, or use `npm run preview` to run with sample data in your browser. Change the title in `frontend/src/App.tsx` and save. Stop the CLI with Ctrl+C.

| Template           | App type    | First screen                                    |
| ------------------ | ----------- | ----------------------------------------------- |
| `event-explorer`   | Connection  | Search events and filter by severity            |
| `remote-driver`    | Data source | Built-in Explorer for remote records (API v2)   |
| `directory-driver` | Data source | Built-in Explorer for local records (API v1)    |
| `local-notes`      | Data source | Browse a local notes file through a Node driver |
| `blank`            | Connection  | Show the connection name                        |
| `blank-datasource` | Data source | Show the connection name with the notes driver  |

Omit `--template` for the interactive picker. `--yes` uses defaults and `--no-install` skips npm install. The destination must be a new directory. Follow the generated README for debugging, driver dependencies and creating unsigned artifacts for review.

Use `--locale en|zh|ja|es` and `--yes --json` to scaffold from an agent. See the generated AGENTS.md or install `npx skills add dorylab/skills --skill dory-app-dev` after publication. For a pre-release kit run `node /path/to/kit/create.mjs` with the same project name and options. The portable kit includes Dory packages and docs. Other npm dependencies may require network access.

With kit 1.1.0 or later, run `npx @getdory/create-app@latest my-db --template remote-driver --yes` to start a driver without a frontend project. Edit `driver/src/index.ts` and the sample record operations. Use `npm test` and `npm run check` before connecting in a host with Explorer driver support (0.44.0+).

Add `--backend typescript` to a Vite template to generate a full-stack sample. Run `npm run generate` after changing `shared/contract.ts`. The browser preview uses fixtures and mock services.
