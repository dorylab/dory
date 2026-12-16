# CLI reference

Use the installed `dory-app` binary or `npm run --silent docs -- api.data --json`. The CLI resolves `--locale`, `DORY_APP_LOCALE`, system locale, then English. `zh-CN`, `ja-JP` and `es-ES` are accepted.

```bash
dory-app docs --search aggregate --json
dory-app docs api.data --locale ja
dory-app docs backend --locale en
dory-app add backend --language typescript --json
dory-app generate --json
dory-app typecheck --json
dory-app doctor --json
dory-app preview --json
dory-app dev --desktop --channel beta
dory-app check --json
dory-app build --target web
dory-app package --target desktop --output dist --json
```

`docs` reads local files without a project. Parse stdout as one JSON object or, for `dev` and `preview`, one event per line. Read `event` and `error.code`, never translated text. For browser `ready` use `data.url`. Treat nonzero exit codes as failure.

See also · [quickstart](quickstart.md) · [development](development.md)
