# Servicios externos y secretos

Usa un servicio y una operación con nombre. Dory gestiona el destino e inserta las credenciales.

En `event-explorer --backend typescript`, `model.generate` declara POST, `/v1/summary`, streaming y autenticación bearer en `backend.services`. Cambia los fragmentos de este archivo simulado para probar la interfaz.

```bash
cat fixtures/services/model/generate.json
npm run preview -- --locale es
```

Declara el alias del servicio, `http.request` y `data.export` en el método. Configura un destino HTTPS autorizado en Dory y obtén permiso aparte para enviar datos. Evita incluir tokens en entradas, registros, almacenamiento, ejemplos o paquetes. Mantén disponibles las demás funciones si se deniega el acceso.

Más información · [backend.permissions](backend.permissions.md) · [backend.streaming](backend.streaming.md) · [backend.testing](backend.testing.md)
