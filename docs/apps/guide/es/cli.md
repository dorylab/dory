# Referencia de la CLI

Usa `dory-app` instalado o `npm run --silent docs -- api.data --json`. El idioma se elige en orden de `--locale`, `DORY_APP_LOCALE`, sistema e inglés. Admite `zh-CN`, `ja-JP` y `es-ES`.

```bash
dory-app docs --search aggregate --json
dory-app docs api.data --locale ja
dory-app docs backend --locale es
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

`docs` funciona sin conexión fuera del proyecto. Lee un objeto JSON o, en `dev` y `preview`, un evento por línea. Usa `event` y `error.code` sin analizar traducciones. El evento `ready` del navegador contiene `data.url`. Un código de salida distinto de cero indica fallo.

Más información · [quickstart](quickstart.md) · [development](development.md)
