# Empaquetado

Genera archivos de revisión sin firmar en `dist`. Comprueba tamaño y SHA-256 de `.doryapp` con `catalog-entry.json`. Excluye datos y secretos. La vista previa funciona sin instalar.

```bash
npm run package
ls dist
```

Las conexiones admiten Desktop y Web. Las rutas web incluyen ID y versión. Compila controladores nativos en cada sistema y arquitectura. Conserva los scripts específicos para dependencias nativas.

Más información · [publishing](publishing.md) · [testing](testing.md)
