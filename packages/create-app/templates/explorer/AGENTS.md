# Dory data source

Read the [English](README.md), [简体中文](README.zh.md), [日本語](README.ja.md) or [Español](README.es.md) guide. Reply in the user's language.

- Use Node.js 24+, npm and strict TypeScript. Run `npm run --silent docs -- api.driver --locale en --json` in the user's locale. Check the actual API version and connection fields in `dory.manifest.json`.
- Implement database operations in `driver/src/`. Use `defineDriver` with `manifest.driver` for capability negotiation, request validation and lifecycle. Declare only capabilities the database supports. Use a stable record ID for inserts, query by ID and return the affected count.
- Keep native Explorer as the default view. Dory manages the connection form, permissions, Work approval and read-back. Do not implement a Work tool, approval UI, model prompt or custom verification method here.
- Keep the sample small and isolated. Use the supplied signal and, for HTTP connections, the host transport. Scope directory access to the selected directory. Do not log connection values, secrets or raw database errors. Close all resources.
- Install database clients with `npm install --prefix driver <client>` and commit both lockfiles. Keep SDK and test tools at the project root.
- Cover successful and rejected calls, cancellation, duplicate writes and read-back in `tests/driver/`. Run the checks listed in the README. Report the test environment and any unverified paths. Use real connections or publish only within the requested scope.
