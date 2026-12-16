# Arquitectura

La página estática se ejecuta en un marco aislado. El SDK usa MessageChannel. El anfitrión valida sesión, usuario, conexión y permisos en cada operación.

La CLI usa datos de ejemplo en el navegador. Desktop permite autorizar una vista temporal. Los paquetes revisados funcionan en Desktop o Web/Docker compatibles. Libera el cliente al cerrar.

Más información · [types](types.md) · [development](development.md) · [packaging](packaging.md)
