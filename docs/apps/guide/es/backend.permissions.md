# Permisos del backend

Cada método declara las páginas y operaciones que necesita. El acceso efectivo depende del usuario y la sesión.

En `backend.methods` usa los identificadores de página del espacio en `views`. La vista de datos tiene su propio UUID. Selecciona solo los permisos de datos o funciones del controlador necesarios. Revisa los permisos firmados antes de instalar.

```bash
npm run docs -- permissions --locale es
npm run check
```

En Desktop autoriza el usuario. En Web instala el administrador de plataforma y siguen aplicándose los permisos de la organización y la conexión. Comprueba `context.backend?.methods` antes de activar controles. Al cerrar la sesión cancela la operación y renueva el contexto.

Más información · [permissions](permissions.md) · [backend.services](backend.services.md) · [api.backend](api.backend.md)
