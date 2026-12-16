# Desarrollo local

En macOS Apple Silicon instala Dory Desktop compatible. Inicia la CLI y aprueba la ruta. Comprueba solicitudes y permisos en el inspector. Usa `npm run preview` para el navegador.

```bash
npm run doctor
npm run dev -- --desktop
```

Vite actualiza componentes. Next.js recarga la página tras una exportación correcta. Si no abre, revisa el canal (`--channel beta`) y repite `doctor`. Cambiar el manifiesto requiere otra autorización.

Más información · [cli](cli.md) · [testing](testing.md)
