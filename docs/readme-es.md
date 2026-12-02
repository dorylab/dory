<p align="center">
  <img src="../public/app.png" alt="Logotipo de Dory" width="120" />
</p>

<h1 align="center">Dory</h1>

<p align="center">
  <a href="https://sourceforge.net/projects/dorystudio/">
    <img src="https://b.sf-syn.com/badge_img/4073857/oss-rising-star-white?achievement=oss-rising-star" alt="SourceForge Rising Star Award" width="125" />
  </a>
  <a href="https://sourceforge.net/projects/dorystudio/">
    <img src="https://b.sf-syn.com/badge_img/4073857/oss-users-love-us-white" alt="SourceForge Users Love Us Award" width="125" />
  </a>
</p>

<p align="center">
  <a href="../README.md">English</a> ·
  <a href="./readme-cn.md">简体中文</a> ·
  <a href="./readme-es.md">Español</a> ·
  <a href="./readme-jp.md">日本語</a>
</p>

**Dory es un espacio de trabajo para el análisis de datos donde personas y agentes de IA colaboran.**

<p align="center">
  <a href="#instalar-en-macos-con-homebrew"><b>🍺 Instalar con Homebrew</b></a> ·
  <a href="https://github.com/dorylab/dory/releases"><b>🍎 Descargar para macOS</b></a> ·
  <a href="https://github.com/dorylab/dory/releases"><b>Descargar para Windows</b></a> ·
  <a href="#primeros-pasos"><b>📦 Primeros pasos</b></a> ·
  <a href="https://www.getdory.dev/docs/deploy/self-hosting"><b>🏠 Alojamiento propio</b></a> ·
  <a href="./mcp.md"><b>Guía de MCP</b></a> ·
  <a href="./github-knowledge-connector.md"><b>Conector de conocimiento de GitHub</b></a> ·
  <a href="./contributing.md"><b>🤝 Cómo contribuir</b></a> ·
  <a href="https://github.com/dorylab/dory"><b>⭐ Dar una estrella en GitHub</b></a>
</p>

Puedes probar Dory sin registrarte. En la pantalla de inicio de sesión, selecciona **Probar Dory sin una cuenta**.

![Tablas, editor SQL y resultados de una consulta en el IDE de Dory](../public/actions.png)

En Dory puedes escribir SQL, explorar bases de datos y revisar resultados. También puedes encargarle a un agente un primer análisis con las definiciones de métricas y las consultas SQL que tu equipo ya ha verificado.

Si una conclusión del informe te plantea otra pregunta, abre la consulta SQL y sus resultados desde el propio gráfico. En el mismo editor puedes ajustar los criterios de cálculo, volver a ejecutar la consulta y actualizar el informe con los nuevos resultados.

Usa Dory como cliente SQL en tu día a día o como entorno en el que Claude Code, Codex CLI y otros agentes compatibles con MCP ejecutan sus consultas.

## ¿Por qué Dory?

Los agentes de IA ya pueden escribir SQL, explorar esquemas y responder preguntas sobre los datos. Para seguir trabajando con una respuesta, el equipo necesita poder hacer lo siguiente.

- Ver la consulta SQL que se ejecutó.
- Comprobar los resultados que devolvió.
- Corregir errores en la consulta.
- Convertir los resultados en gráficos o exportarlos.
- Conservar el contexto de un análisis que abarca varios pasos.
- Continuar la investigación en un espacio de trabajo SQL.

Dory reúne estos pasos en un mismo lugar.

## ¿Cómo funciona Dory?

La interfaz de Dory y los agentes utilizan las mismas funciones de acceso a las bases de datos.

- Desde el cliente SQL, puedes escribir y ejecutar consultas, explorar esquemas, filtrar resultados, crear gráficos y guardar consultas.
- Mediante MCP, un agente puede enumerar conexiones, explorar esquemas, ejecutar SQL de solo lectura, crear pestañas y organizar su trabajo.
- El trabajo del agente queda en un espacio editable. Puedes abrir las consultas y sus resultados para continuar el análisis.

En la base de conocimiento **Hacker News Rankings**, el equipo clasifica los dominios por número de publicaciones distintas que alcanzaron los diez primeros puestos. Una publicación cuenta una sola vez, aunque aparezca varias veces entre las diez primeras.

![Definición de la métrica de clasificación en la base de conocimiento Hacker News Rankings](../public/readme/hn-knowledge.png)

Selecciona **Continuar análisis** en el informe para hacer otra pregunta en Work sin perder de vista el gráfico. Por ejemplo, la BBC subió al segundo puesto en la última semana. ¿Qué publicaciones suyas llegaron a los diez primeros puestos en esos siete días?

![En Work se escribe una pregunta sobre las publicaciones de la BBC a la izquierda y se consulta la clasificación de dominios de Hacker News de la última semana a la derecha](../public/readme/hn-work.png)

<details>
<summary>Ver cómo abrir el SQL desde un informe de Hacker News y actualizar el gráfico</summary>

El agente genera un informe que clasifica los dominios a partir de todas las instantáneas. Para ver la clasificación de la última semana, abre la consulta SQL del gráfico y limita el período a los últimos siete días del conjunto de datos. Al volver a ejecutar la consulta, GitHub sigue en cabeza con 19 publicaciones. La BBC, que ocupaba el quinto puesto en el período completo, sube al segundo con 5.

![Informe con la clasificación de dominios de Hacker News a partir de todas las instantáneas](../public/readme/hn-report.png)

![Editor SQL con el filtro de los últimos siete días y los resultados de la consulta](../public/readme/hn-sql.png)

![Gráfico del mismo informe actualizado con la clasificación de los últimos siete días](../public/readme/hn-updated.png)

</details>

## Dory y un servidor MCP básico para bases de datos

| Función | Servidor MCP básico para bases de datos | Dory |
| --- | ---: | ---: |
| Ejecución de SQL por parte de agentes | ✅ Sí | ✅ Sí |
| Exploración de esquemas | ✅ Sí | ✅ Sí |
| Pestañas SQL editables | ❌ No | ✅ Sí |
| Resultados persistentes | ❌ No | ✅ Sí |
| Gráficos y filtros | ❌ No | ✅ Sí |
| Revisión por parte del equipo | Limitada | ✅ Sí |
| Consultas guardadas y contexto del espacio de trabajo | Limitados | ✅ Sí |
| Uso diario como cliente SQL | ❌ No | ✅ Sí |

## ✨ Funciones principales

### Espacios editables para el trabajo de los agentes

El trabajo que hace un agente con la base de datos se conserva más allá de la conversación.

- Abre las pestañas SQL que haya creado el agente.
- Revisa consultas, resultados, filtros, gráficos y contexto guardado.
- Modifica el SQL generado y vuelve a ejecutarlo.
- Retoma la ejecución del agente (Agent Run) desde el mismo espacio de trabajo.

### MCP de escritorio para Claude Code y Codex CLI

Dory Desktop ofrece un servicio MCP local que permite a los agentes externos utilizar tus conexiones a bases de datos. Dory gestiona la autorización, por lo que puedes conectarlos sin copiar tokens a mano.

- Conecta Claude Code, Codex CLI u otro cliente compatible con MCP.
- Consulta las conexiones de Dory, explora esquemas, accede a las consultas guardadas y ejecuta SQL de solo lectura.
- La aplicación de escritorio gestiona automáticamente los permisos y los tokens de acceso a MCP.

### Un espacio SQL para el trabajo diario

- Editor SQL con varias pestañas y varios conjuntos de resultados.
- Explorador de esquemas para consultar tablas, columnas y otros objetos de la base de datos.
- Consultas guardadas para reutilizar análisis.
- Historial de consultas ejecutadas y contexto del espacio de trabajo.

### Explorador de esquemas

Explora bases de datos con un mapa interactivo de tablas y sus relaciones.

- Consulta las claves primarias y foráneas y las relaciones entre esquemas.
- Busca tablas, filtra por esquema y alterna entre todas las columnas y solo las claves.
- Organiza el grafo automáticamente, ajústalo a la ventana o abre una tabla desde el mapa.
- Exporta el diagrama completo como PNG o SVG.

![Diagrama del esquema con las tablas, sus columnas y las relaciones entre ellas](../public/schema-graph.png)

### Resultados, filtros y gráficos

- Examina los resultados de una consulta en una tabla.
- Filtra, busca y revisa las filas devueltas.
- Crea gráficos a partir de los resultados en el propio espacio de trabajo.
- Conserva el vínculo entre cada conjunto de resultados y la consulta SQL que lo generó.

### Un asistente de IA que conoce el esquema

El asistente de Dory trabaja con el esquema de tu base de datos y el contexto de la consulta actual.

- Genera SQL a partir de una petición en lenguaje natural.
- Reescribe, corrige o explica consultas SQL en la pestaña actual.
- Utiliza el esquema y el contexto de la consulta para preparar sus respuestas.
- Ofrece la asistencia directamente en tu espacio de trabajo SQL.

### Consultas guardadas y contexto reutilizable

- Guarda las consultas SQL que quieras volver a usar.
- Organiza las consultas por conexión y espacio de trabajo.
- Recupera un análisis anterior para continuarlo por tu cuenta o con un agente.
- Conserva el contexto entre conversaciones.

### Bases de datos compatibles

Dory es un cliente SQL con controladores para distintas bases de datos. Algunas cuentan además con funciones específicas.

| Base de datos | Compatibilidad |
| --- | --- |
| <img src="../apps/web/public/images/logos/clickhouse.svg" alt="" width="18" height="18" /> ClickHouse | ✅ Integración avanzada |
| <img src="../apps/web/public/images/logos/postgresql.svg" alt="" width="18" height="18" /> PostgreSQL | ✅ Compatible |
| <img src="../apps/web/public/images/logos/neon.svg" alt="" width="18" height="18" /> Neon | ✅ Compatible |
| <img src="../apps/web/public/images/logos/supabase.svg" alt="" width="18" height="18" /> Supabase | ✅ Compatible |
| <img src="../apps/web/public/images/logos/cloudflare.svg" alt="" width="18" height="18" /> Cloudflare D1 | ✅ Compatible |
| <img src="../apps/web/public/images/logos/mysql.svg" alt="" width="18" height="18" /> MySQL | ✅ Compatible |
| <img src="../apps/web/public/images/logos/mariadb.svg" alt="" width="18" height="18" /> MariaDB | ✅ Compatible |
| <img src="../apps/web/public/images/logos/sqlite.svg" alt="" width="18" height="18" /> SQLite | ✅ Compatible |
| <img src="../apps/web/public/images/logos/duckdb.svg" alt="" width="18" height="18" /> DuckDB | ✅ Compatible |
| <img src="../apps/web/public/images/logos/sqlserver.svg" alt="" width="18" height="18" /> SQL Server | ✅ Compatible |
| <img src="../apps/web/public/images/logos/oracle.svg" alt="" width="18" height="18" /> Oracle | ✅ Compatible |
| <img src="../apps/web/public/images/logos/snowflake.svg" alt="" width="18" height="18" /> Snowflake | ✅ Compatible |

### Integración avanzada con ClickHouse

Dory ofrece una interfaz nativa para los equipos que administran ClickHouse.

- Supervisa las consultas lentas, los errores, los usuarios activos, la latencia y el volumen de consultas por unidad de tiempo.
- Filtra por usuario, base de datos, tipo de consulta y período.
- Gestiona usuarios y roles sin escribir cada sentencia `GRANT` o `CREATE USER`.
- Aplica cambios de permisos en todo el clúster con `ON CLUSTER`.

![Panel de supervisión de ClickHouse con la actividad de las consultas y su latencia](../public/monitor-overview.png)

<a name="primeros-pasos"></a>

## 🚀 Primeros pasos

### Instalar en macOS con Homebrew

```bash
brew install dorylab/dory/dory
```

### Ejecutar con Docker

Con Docker instalado, ejecuta este comando para iniciar Dory Web.

```bash
docker run -d --name dory \
  -p 3000:3000 \
  -e DS_SECRET_KEY="$(openssl rand -base64 32 | tr -d '\n')" \
  -e BETTER_AUTH_SECRET="$(openssl rand -hex 32)" \
  -e BETTER_AUTH_URL="http://localhost:3000" \
  -e DORY_AI_PROVIDER=openai \
  -e DORY_AI_MODEL=gpt-4o-mini \
  -e DORY_AI_API_KEY=your_api_key_here \
  -e DORY_AI_URL=https://api.openai.com/v1 \
  -e NEXT_PUBLIC_REQUIRE_EMAIL_VERIFICATION=false \
  -e DORY_INIT_USER_EMAIL=admin@getdory.dev \
  -e DORY_INIT_USER_PASSWORD=admin \
  dorylab/dory:latest
```

Credenciales predeterminadas de administración

Usuario: `admin@getdory.dev`

Contraseña: `admin`

Configura la cuenta de administración inicial con `DORY_INIT_USER_EMAIL` y `DORY_INIT_USER_PASSWORD`. Para activar la verificación por correo, establece `NEXT_PUBLIC_REQUIRE_EMAIL_VERIFICATION=true` y configura `RESEND_API_KEY` y una dirección de remitente verificada en `EMAIL_FROM`.

### Alojar Dory en tu servidor con Docker Compose

Docker Compose ejecuta Dory en tu propio servidor con una instancia dedicada de PostgreSQL y volúmenes persistentes.

```bash
cp docker-compose.env.example .env
# Edita .env y sustituye todos los secretos y contraseñas de ejemplo.
docker compose up -d
```

Consulta la [guía de instalación en tu propio servidor](https://www.getdory.dev/docs/deploy/self-hosting) para ver las instrucciones completas.

## 🧩 Skill de Dory para agentes

Instala la skill de Dory en Codex, ChatGPT, Claude u otro cliente compatible con Agent Skills.

```bash
npx skills add https://github.com/dorylab/skills --skill dory
```

La skill indica al agente cuándo usar Dory, cómo llamar a sus herramientas MCP y cómo guardar las consultas SQL, los resultados y las conclusiones en un espacio editable. Configura MCP por separado para dar al agente acceso a las bases de datos.

## 🔗 CLI y MCP de Dory

### MCP en Dory Desktop

Dory Desktop incluye un servicio MCP local que permite a los agentes utilizar tus conexiones de Dory sin copiar manualmente un token de la API.

La [guía de MCP de Dory](./mcp.md) explica las tres formas de conectarse.

- **MCP en Dory Desktop.** Activa el servicio HTTP local desde la aplicación de escritorio. Dory gestiona la autorización.
- **MCP desde la CLI.** Usa `@getdory/cli` para ejecutar un servicio autónomo mediante stdio o un servidor HTTP sin interfaz gráfica.
- **Adaptador para Dory Web.** Conecta un cliente a una instalación de Dory Web mediante `mcp login` y `mcp bridge`.

Para activar MCP en Dory Desktop, sigue estos pasos.

1. Abre Dory Desktop.
2. Ve a **Ajustes → Acceso de agentes**.
3. Activa **Habilitar**.
4. Añade a tu cliente MCP la dirección local que aparece en la aplicación.

La dirección predeterminada del servicio MCP de escritorio es la siguiente.

```text
http://127.0.0.1:3318/api/mcp
```

En Codex CLI, ejecuta estos comandos.

```bash
codex mcp add dory --url http://127.0.0.1:3318/api/mcp
codex mcp list
```

En Claude Code, ejecuta estos comandos.

```bash
claude mcp add --transport http dory http://127.0.0.1:3318/api/mcp
claude mcp list
```

Dory gestiona automáticamente la autorización de MCP en el escritorio. A través del servicio local, el agente puede enumerar conexiones, explorar esquemas, leer consultas guardadas, previsualizar tablas, ejecutar consultas de solo lectura y reunir contexto para analizar las bases de datos conectadas.

En otros entornos, incluidos los servidores sin interfaz gráfica, utiliza [`@getdory/cli`](../packages/cli/README.md) y sigue la [guía de MCP de Dory](./mcp.md).

### Configuraciones con CLI, sin interfaz gráfica y con puente web

Usa `@getdory/cli` para ejecutar MCP o las acciones de Dory sin abrir la aplicación de escritorio. Puedes iniciar un servidor MCP independiente por stdio o HTTP, usar los datos de escritorio con `--data desktop` o conectarte a una instalación de Dory Web mediante un puente.

Usa stdio cuando el cliente MCP y Dory se ejecuten en el mismo equipo.

```bash
codex mcp add dory -- npx -y @getdory/cli mcp serve --stdio --data standalone
codex mcp list
```

```bash
claude mcp add dory -- npx -y @getdory/cli mcp serve --stdio --data standalone
claude mcp list
```

Para mantener un servicio HTTP local en ejecución, genera un token e inicia el servidor.

```bash
npx -y @getdory/cli mcp token create --data standalone --name "local-http"

export DORY_MCP_TOKEN="dory_mcp_..."

npx -y @getdory/cli mcp serve \
  --http \
  --host 127.0.0.1 \
  --port 3318 \
  --token "$DORY_MCP_TOKEN" \
  --data standalone
```

Conecta Codex CLI a ese servicio HTTP.

```bash
codex mcp add \
  --url http://127.0.0.1:3318/api/mcp \
  --bearer-token-env-var DORY_MCP_TOKEN \
  dory
```

Conecta Claude Code a ese servicio HTTP.

```bash
claude mcp add \
  --transport http \
  dory \
  http://127.0.0.1:3318/api/mcp \
  --header "Authorization: Bearer $DORY_MCP_TOKEN"
```

Usa un puente para conectarte a una instalación de Dory Web.

```bash
npx -y @getdory/cli mcp login --url https://your-dory-host
codex mcp add dory-hosted -- npx -y @getdory/cli mcp bridge --url https://your-dory-host
claude mcp add dory-hosted -- npx -y @getdory/cli mcp bridge --url https://your-dory-host
```

Consulta la [guía de la CLI](../packages/cli/README.md) para conocer las opciones de almacenamiento y ejecución sin interfaz gráfica, o usa el [paquete independiente del puente MCP](../packages/mcp/README.md).

## 🧠 Proveedores de IA compatibles

Dory admite varios proveedores de IA. Puedes cambiar de proveedor mediante variables de entorno sin modificar el código.

| Proveedor | Valor de `DORY_AI_PROVIDER` | Descripción |
| --- | --- | --- |
| OpenAI | `openai` | Proveedor predeterminado. Utiliza la API oficial de OpenAI. |
| Compatible con OpenAI | `openai-compatible` | Cualquier servicio compatible con la API de OpenAI. |
| Anthropic | `anthropic` | Modelos Claude de Anthropic. |
| Google | `google` | Modelos Gemini de Google. |
| Qwen (Alibaba) | `qwen` | Modelos Qwen a través de la API de DashScope compatible con OpenAI. |
| xAI | `xai` | Modelos Grok de xAI. |

## 🗺️ Hoja de ruta

- [Hoja de ruta de Dory](../ROADMAP.md)
- [Conversación n.º 35 en GitHub](https://github.com/dorylab/dory/discussions/35)

## ⚙️ Tecnologías

- Next.js + React + Tailwind
- Drizzle ORM
- Integración de varios modelos mediante AI SDK
- PGlite
- Resend
- shadcn/ui
- Monaco Editor

## 🎯 ¿A quién va dirigido?

- Profesionales de ingeniería de datos
- Analistas de datos
- Equipos de plataformas de bases de datos
- Desarrolladores de agentes que necesitan una capa de ejecución para bases de datos
- Equipos de operaciones de ClickHouse

## Almacenamiento de datos

Dory Desktop guarda en el dispositivo los datos del espacio de trabajo, como las pestañas SQL y las consultas guardadas. Una instalación con Docker Compose guarda esos datos en su base de datos PostgreSQL. Las solicitudes de IA se envían al proveedor configurado para el espacio de trabajo o la instalación.

## 📄 Licencia

Dory es de código abierto y se distribuye bajo la [licencia Apache-2.0](../LICENSE).
