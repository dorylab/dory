# Tema e interfaz

Coloca `DoryProvider` sobre la página para gestionar el SDK y la caché. Importa los estilos una vez. Prueba carga, vacío, errores y foco en ambos temas.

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

Más información · [api.app](api.app.md) · [i18n](i18n.md)
