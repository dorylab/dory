# Publicación

Para publicar una fuente, elige un ID estable fuera de `local.*`, indica el editor y completa `description` en `package.json`. Confirma ambos archivos de bloqueo y la nueva versión en `main`. Ejecuta el flujo de publicación solo con autorización.

```bash
gh workflow run ci.yml --ref main -f publish=true
```

El flujo prueba y empaqueta para macOS arm64, Linux x64 y Linux arm64 y publica en GitHub con sumas de comprobación y pruebas de procedencia. Para la primera revisión, envía `<id>.registration.json` y `<id>.manifest.json` a `catalog/requests/` de [dorylab/dory-apps](https://github.com/dorylab/dory-apps). El responsable revisa el repositorio, el flujo, el manifiesto y los permisos.

App Center firma el catálogo tras la aprobación. Las versiones ordinarias se sincronizan automáticamente tras la verificación. Solicita otra revisión si cambian los permisos, el origen, el flujo u otros datos revisados. Si falla la verificación se conserva el catálogo anterior. Mantén los canales anteriores y las claves de firma fuera del complemento.

Más información · [packaging](packaging.md) · [permissions](permissions.md)
