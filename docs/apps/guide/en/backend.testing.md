# Debugging and testing

Use fixtures to test both sides of the contract before connecting a real database.

In one terminal start `npm run preview`. Edit a React heading and a handler in separate saves. Check that the next request reflects the edit and a failed build retains the previous version. Run these checks in a second terminal.

```bash
npm test
npm run typecheck
npm run --silent check -- --json
```

Use `@getdory/app-kit/testing.mjs` to compile the test app with `compileBackend`, then call `runBackend` with fixture operations. Test a denied method, malformed input, cancellation and a failed service. For Desktop use `npm run dev -- --desktop` with a new grant for any real table.

See also · [development](development.md) · [testing](testing.md) · [backend.packaging](backend.packaging.md)
