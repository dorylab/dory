# Your first backend

Add on-demand TypeScript logic to either kind of Dory App. Start with the smallest connection app and a local sample.

Use Node.js 24 and npm. Before publication replace `npx @getdory/create-app@latest` with `node /path/to/kit/create.mjs`. Keep the preview process running.

```bash
npx @getdory/create-app@latest my-greeting --template blank --backend typescript --locale en --yes
cd my-greeting
npm run preview -- --locale en
```

Change the separator in `backend/src/index.ts` and call `greet` again. Check the connection name in the result. For an existing app run `npx dory-app add backend --language typescript`, inspect the generated contract and call its method from `frontend/src/App.tsx`. A UI-only app can omit the backend.

See also · [backend.contracts](backend.contracts.md) · [api.backend](api.backend.md) · [backend.testing](backend.testing.md)
