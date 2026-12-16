# Especificación del entorno de ejecución

El host selecciona el entorno y la ABI del manifiesto de distribución. Solo acepta `javascript` ABI 1. QuickJS se ejecuta en otro proceso y crea memoria nueva en cada llamada. Una ABI desconocida impide la activación.

`backend/index.js` admite 4 MiB y `backend/contract.json` admite 1 MiB. La huella cubre bytes, rutas, entorno, ABI y contrato normalizado. Los servicios simulados solo afectan al desarrollo. Python, Rust y Go son objetivos futuros. Las aplicaciones no instalan intérpretes.

[architecture.capabilities](architecture.capabilities.md) · [backend.runtime](backend.runtime.md) · [backend.packaging](backend.packaging.md)
