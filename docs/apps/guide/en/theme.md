# Theme and UI

Keep `DoryProvider` above the editable page. It owns one SDK and query cache. Import the shared styles once. Test loading, empty, error and keyboard focus in both themes.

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

See also · [api.app](api.app.md) · [i18n](i18n.md)
