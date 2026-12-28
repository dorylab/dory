# Desarrollo con un agente

Sustituye la tarea entre corchetes y pégala en tu agente. Por ejemplo, filtra registros de API de ClickHouse por estado y abre un registro.

```text
Crea una Dory App para [describe la tarea]. Sigue la habilidad dory-app-dev o el archivo AGENTS.md del proyecto. Para una fuente usa remote-driver o directory-driver con Explorer. Si creas una interfaz propia, admite cuatro idiomas. Prueba con datos de ejemplo y empaqueta en local. Entrega la vista previa, los comandos, los resultados y la ruta del paquete. Pide autorización antes de usar datos reales, firmar o publicar. Añade un backend TypeScript aislado si hace falta. Simula los servicios y pide permiso antes de enviar datos.
```

Tras la publicación instala la habilidad con este comando. Antes puedes usar la carpeta `skills/dory-app-dev` del kit o el archivo `AGENTS.md` del proyecto.

```bash
npx skills add dorylab/skills --skill dory-app-dev
```

En Codex ejecuta `codex plugin marketplace add dorylab/skills` y selecciona Dory App Developer. Revisa los cambios, prueba la vista previa y comprueba los resultados. Evita incluir credenciales.

Más información · [quickstart](quickstart.md) · [examples](examples.md) · [cli](cli.md) · [testing](testing.md) · [backend](backend.md)
