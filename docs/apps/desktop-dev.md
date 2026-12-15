# Run connection apps in Desktop development

On macOS arm64, prepare the [local development environment](../contributing.md) with a writable PGlite database. Close any existing dev server on port 3000. Start both processes from the same interactive shell at the repository root so Electron and the Next server inherit a fresh shared secret.

```sh
export DORY_RUNTIME=desktop NEXT_PUBLIC_DORY_RUNTIME=desktop DB_TYPE=pglite
export ELECTRON_START_URL=http://localhost:3000
export DORY_LOCAL_RUNTIME_SECRET="$(node -p "require('node:crypto').randomBytes(32).toString('base64url')")"
yarn dev --hostname localhost --port 3000 &
```

Wait for Next to report that it is ready. In the same shell, run `yarn electron:dev`. Open an installed connection app from a compatible connection. If it reports `FORBIDDEN`, check that both processes started with the same environment and origin. The desktop bridge accepts development secrets only for `localhost` and `127.0.0.1`.

After closing Electron, run `fg` and press Ctrl+C to stop the Next server. Run `unset DORY_LOCAL_RUNTIME_SECRET` or close the shell. Generate a fresh secret for the next session. Keep it out of files, logs and `NEXT_PUBLIC_*` variables.

Packaged Desktop builds continue to use the secret recorded by the active Local Runtime.
