# 命令行参考

使用安装后的 `dory-app` 或 `npm run --silent docs -- api.data --json`。语言按 `--locale`、`DORY_APP_LOCALE`、系统语言、英语的顺序确定。支持 `zh-CN`、`ja-JP` 和 `es-ES`。

```bash
dory-app docs --search aggregate --json
dory-app docs api.data --locale ja
dory-app docs backend --locale zh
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

`docs` 在项目外也可离线使用。普通命令输出一个 JSON 对象，`dev` 和 `preview` 每行一个事件。解析 `event` 和 `error.code`，不要依赖翻译文本。浏览器 `ready` 事件的 `data.url` 是预览地址。非零退出码表示失败。

相关文档 · [quickstart](quickstart.md) · [development](development.md)
