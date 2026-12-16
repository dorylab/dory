# Dependencias

Usa Node.js 24 y npm. Registra `package-lock.json` para la interfaz, el backend y las herramientas. Las fuentes de datos también requieren `driver/package-lock.json`.

Ejecuta `npm ci` en la raíz y añade `npm ci --prefix driver` para fuentes de datos. Las bibliotecas JavaScript del backend deben empaquetarse sin código nativo ni API del sistema. Instala dependencias específicas de cada plataforma en el controlador. Revísalas antes de ejecutar scripts.

[project.quality](project.quality.md) · [datasource](datasource.md) · [packaging](packaging.md)
