# 宿主能力协议

发送方法名和符合 `input` 的 JSON 值。宿主绑定当前应用、页面、连接、用户和组织，验证嵌套操作，并在交付结果前复核会话。

连接应用通过 `ctx.data.query` 查询命名视图，数据源应用通过 `ctx.data.scan` 调用当前驱动。依次消费进度、数据块和校验后的结果。通过 `AbortController` 取消。遇到错误或权限撤销时终止本次请求。重试写操作前需要确保幂等。

[backend.permissions](backend.permissions.md) · [backend.streaming](backend.streaming.md) · [backend.queries](backend.queries.md)
