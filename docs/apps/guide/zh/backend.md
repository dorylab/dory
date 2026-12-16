# 第一个应用后端

两种 Dory App 都能按需运行 TypeScript 逻辑。先从最小的连接应用和本地样例开始。

请使用 Node.js 24 和 npm。正式发布前把 `npx @getdory/create-app@latest` 替换为 `node /path/to/kit/create.mjs`。预览期间保持进程运行。

```bash
npx @getdory/create-app@latest my-greeting --template blank --backend typescript --locale zh --yes
cd my-greeting
npm run preview -- --locale zh
```

修改 `backend/src/index.ts` 中的分隔符，再次调用 `greet`，确认结果包含连接名。已有项目运行 `npx dory-app add backend --language typescript`，检查生成的契约，在 `frontend/src/App.tsx` 中调用相应方法。纯前端应用可以省略后端。

相关文档 · [backend.contracts](backend.contracts.md) · [api.backend](api.backend.md) · [backend.testing](backend.testing.md)
