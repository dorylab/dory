# Desarrollo local

En macOS Apple Silicon instala Dory Desktop compatible. Inicia la CLI y aprueba la ruta. Comprueba solicitudes y permisos en el inspector. Usa `npm run preview` para el navegador.

```bash
npm run doctor
npm run dev -- --desktop
```

Revisa las solicitudes, los permisos y los diagnósticos. Vuelve a aprobar los cambios del manifiesto. Si Desktop no abre, comprueba `--channel beta` y ejecuta `npm run doctor`.

Más información · [cli](cli.md) · [testing](testing.md)
