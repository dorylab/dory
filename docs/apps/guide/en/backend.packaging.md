# Packaging a full-stack app

Ship your frontend, optional backend and optional native driver as one versioned package.

Pin dependencies and commit the lockfile. Run at the project root and compare the checksums and catalog entries for each target.

```bash
npm run build
npm run --silent package -- --target all --json
```

Only `frontend/out` is public. Verify `backend/index.js` and `backend/contract.json` in the archive. Connection apps can build both targets at once. Build drivers on macOS arm64 and Linux x64 or arm64 separately. App Center requires a reviewed, signed catalog and a host supporting the backend manifest. Keep release keys outside the app.

See also · [packaging](packaging.md) · [publishing](publishing.md) · [backend.permissions](backend.permissions.md)
