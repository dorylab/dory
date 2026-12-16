# 主题与界面

将 `DoryProvider` 放在页面上层，由它管理 SDK 和查询缓存。共享样式只导入一次。在明暗两种主题中检查加载、空状态、错误和键盘焦点。

```tsx
import '@getdory/app-ui/styles.css';
import { DoryProvider, useDoryContext } from '@getdory/app-ui';

function Name() {
    const { connectionName } = useDoryContext();
    return <strong style={{ color: 'var(--foreground)' }}>{connectionName}</strong>;
}

export default function Root() {
    return <DoryProvider><Name /></DoryProvider>;
}
```

相关文档 · [api.app](api.app.md) · [i18n](i18n.md)
