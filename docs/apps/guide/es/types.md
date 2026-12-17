# Tipos de aplicación

Elige `connection` para añadir una página a ClickHouse, Doris, DuckDB o StarRocks. Dory gestiona la conexión, como en Log Viewer.

Usa `datasource` para un formulario de conexión, un controlador y un espacio propios, como LanceDB Studio. Empieza con `local-notes`. Cambiar el ID separa el estado guardado.

Más información · [connection](connection.md) · [datasource](datasource.md) · [permissions](permissions.md)

Ambos tipos admiten un backend TypeScript aislado con `--backend typescript`. Log Viewer y LanceDB Studio usan Vite y comparten contratos entre la interfaz y el backend. [backend](backend.md)
