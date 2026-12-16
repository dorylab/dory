# External services and secrets

Use a named service and operation. Dory owns the endpoint and injects credentials.

Start from `event-explorer --backend typescript`. Its `model.generate` operation declares POST, `/v1/summary`, streaming and bearer authentication in `backend.services`. Preview loads the following mock file. Replace its chunks to test the UI.

```bash
cat fixtures/services/model/generate.json
npm run preview -- --locale en
```

Declare the service alias under the calling method with `http.request` and `data.export`. Bind an approved HTTPS destination in Dory and obtain separate consent to send connection data. Keep tokens out of inputs, logs, storage, fixtures and bundles. Blocked or missing bindings should leave unrelated methods usable.

See also · [backend.permissions](backend.permissions.md) · [backend.streaming](backend.streaming.md) · [backend.testing](backend.testing.md)
