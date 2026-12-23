# Backend permissions

Each method declares the pages and operations it needs. Actual access depends on user and session grants.

In `backend.methods`, use workspace page IDs for `views`. A named data view has its own UUID. List only the needed subset of top-level data permissions or driver capabilities. Inspect the signed access summary before installation.

```bash
npm run docs -- permissions --locale en
npm run check
```

On Desktop the user approves access. On Web, platform admins manage installation. Docker organization owners and admins can also install apps. Organization grants and personal connection permissions still apply. Check `context.backend?.methods` before enabling controls. When a session closes, stop the old request and refresh the context.

See also · [permissions](permissions.md) · [backend.services](backend.services.md) · [api.backend](api.backend.md)
