# テーマと UI

編集する画面の上に `DoryProvider` を置き、SDK とキャッシュを管理させます。共通スタイルは一度読み込み、両テーマで読み込み、空、エラー、フォーカスを確認します。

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

関連ガイド · [api.app](api.app.md) · [i18n](i18n.md)
