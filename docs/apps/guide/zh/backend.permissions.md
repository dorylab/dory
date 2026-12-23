# 后端权限

每个方法声明允许访问它的页面和所需操作。实际权限取决于用户与会话授权。

在 `backend.methods` 的 `views` 填写工作空间页面 ID。命名数据视图使用独立 UUID。仅声明所需的应用数据权限或驱动能力子集。安装前检查签名包的权限摘要。

```bash
npm run docs -- permissions --locale zh
npm run check
```

Desktop 上由用户授权。Web 上平台管理员负责安装，Docker 中的组织所有者和管理员也可安装。组织授权和个人连接权限依然生效。启用控件前检查 `context.backend?.methods`。会话关闭后停止旧请求，重新获取上下文。

相关文档 · [permissions](permissions.md) · [backend.services](backend.services.md) · [api.backend](api.backend.md)
