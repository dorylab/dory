# 架构

静态页面运行在沙箱 iframe 中。SDK 通过 MessageChannel 与宿主交换类型化消息。宿主逐次校验会话、用户、连接和权限。

浏览器预览使用本地 CLI 和样例数据。Desktop 可授权临时视图。审核后的构建可在 Desktop 或受支持的 Web/Docker 宿主上运行。页面卸载时释放客户端。

相关文档 · [types](types.md) · [development](development.md) · [packaging](packaging.md)
