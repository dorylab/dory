# Permisos

Comprueba `context.capabilities` por sesión. Declara `schema.read` para listar vistas, `data.read` para consultar y `data.aggregate` para contar. Oculta acciones sin permiso y gestiona denegaciones posteriores.

`views.manage` requiere editar conexiones y `workspace.openSqlConsole` exige acceso SQL. Las fuentes negocian capacidades y métodos en `hello`. No incrustes credenciales.

Más información · [api.app](api.app.md) · [api.views](api.views.md) · [api.workspace](api.workspace.md)
