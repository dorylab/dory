# 外部服务与密钥

使用命名服务和操作。Dory 管理地址并代为注入凭据。

从 `event-explorer --backend typescript` 开始。`backend.services` 为 `model.generate` 声明 POST、`/v1/summary`、流式响应及 Bearer 身份验证。预览读取以下模拟文件，替换文本块即可测试界面。

```bash
cat fixtures/services/model/generate.json
npm run preview -- --locale zh
```

调用方法必须列出服务别名、`http.request` 和 `data.export`。在 Dory 绑定获准的 HTTPS 地址，发送连接数据需另行授权。禁止把令牌写入参数、日志、存储、样例和包。绑定缺失或被拒时，其他方法应继续可用。

相关文档 · [backend.permissions](backend.permissions.md) · [backend.streaming](backend.streaming.md) · [backend.testing](backend.testing.md)
