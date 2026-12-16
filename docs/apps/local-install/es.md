# Instalar una app privada de Dory

Abre **Centro de aplicaciones → Instalar desde archivos locales** para usar una app compilada sin publicarla. Desktop copia la app en tu perfil. En Web o Docker autogestionados, activa primero el Centro de aplicaciones. Solo el administrador de la plataforma puede subir y gestionar apps locales. La instalación se aplica a todas las organizaciones del servidor. Headless no incluye el Centro de aplicaciones.

## Preparar los archivos

Si ya tienes una compilación de confianza, pasa al siguiente paso. En un proyecto propio, asigna un ID único como `local.events` en `dory.manifest.json`. Desde la raíz del proyecto, elige un comando según el destino.

| Destino                  | Crear carpeta                       | Crear paquete                         |
| ------------------------ | ----------------------------------- | ------------------------------------- |
| Desktop en macOS arm64   | `npm run build -- --target desktop` | `npm run package -- --target desktop` |
| Web en Linux x64 o arm64 | `npm run build -- --target web`     | `npm run package -- --target web`     |

Compila las apps de origen de datos en el sistema operativo y la arquitectura de CPU de destino. Excluye las credenciales y los datos reales.

## Instalar y actualizar

1. En **Elegir carpeta de la app**, selecciona la raíz del proyecto o su carpeta `.dory/build`. Si el navegador oculta la carpeta, pulsa **Elegir archivo .doryapp** y selecciona el paquete correspondiente en `dist/`.
2. Contrasta el ID, la versión, los permisos y el SHA-256 del contenido con una fuente fiable. Dory no ha revisado la app ni verificado la identidad de su autor. El hash se calcula sobre los archivos extraídos y difiere del hash del paquete comprimido.
3. Para una app de origen de datos, activa **Permitir controladores nativos locales** y confirma la compilación. Estos controladores se ejecutan fuera del entorno aislado con los permisos de Dory o del proceso del servidor. Cada instalación, actualización y reversión requiere confirmación.
4. Confirma la instalación y mantén abierto el Centro de aplicaciones durante la verificación. Dory valida la copia antes de activarla. Cambiar la carpeta original deja intacta la versión instalada.

Para **Actualizar desde archivos locales**, conserva el ID, el autor, el tipo y el ID del controlador. Usa una versión superior a la instalada y a la de reversión. Vuelve a compilar y selecciona los archivos nuevos. Al bloquear los controladores nativos locales, se cierran las sesiones y se desactivan las apps afectadas. Para reanudarlas, permite los controladores y activa cada app.

[Centro de aplicaciones y configuración del servidor](../README.md) · [Empaquetado](../guide/es/packaging.md)
