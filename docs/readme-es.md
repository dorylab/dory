<p align="center">
  <img src="../public/app.png" alt="Dory" width="96" />
</p>

<h1 align="center">Dory</h1>

<p align="center"><strong>Un espacio de trabajo para el análisis de datos donde colaboran personas y agentes de IA</strong></p>

<p align="center"><a href="../README.md">English</a> · <a href="./readme-cn.md">简体中文</a> · Español · <a href="./readme-jp.md">日本語</a></p>

<p align="center">
  <a href="https://sourceforge.net/projects/dorystudio/"><img src="https://b.sf-syn.com/badge_img/4073857/oss-rising-star-white?achievement=oss-rising-star" alt="Distinción Rising Star de SourceForge" width="125" /></a>
  <a href="https://sourceforge.net/projects/dorystudio/"><img src="https://b.sf-syn.com/badge_img/4073857/oss-users-love-us-white" alt="Distinción Users Love Us de SourceForge" width="125" /></a>
</p>

Pídele a un agente que consulte tu base de datos y prepare un informe con las definiciones de métricas de tu equipo. ¿Quieres comprobar una cifra? Abre el SQL y los resultados del gráfico, ajusta la consulta, vuelve a ejecutarla y actualiza el mismo informe.

[Descargar Dory Desktop](https://github.com/dorylab/dory/releases) · [📦 Primeros pasos](#primeros-pasos) · [🔗 Conectar Codex o Claude Code](#conectar-un-agente-externo) · [🏠 Alojamiento propio](https://www.getdory.dev/docs/deploy/self-hosting)

Puedes [probar Dory en el navegador](https://app.getdory.dev/sign-in) sin registrarte. En la pantalla de inicio de sesión, selecciona **Probar Dory sin una cuenta** (**Try Dory without an account** en inglés).

## 🎯 ¿Qué dominios tuvieron más publicaciones distintas entre los diez primeros puestos de Hacker News?

**Decide cómo contar las publicaciones.** Una publicación puede aparecer entre los diez primeros puestos en varias capturas del ranking. En el proyecto de ejemplo Hacker News Demo, la base de conocimiento indica que cada publicación cuenta una sola vez para su dominio. Con ese criterio, el agente sitúa a GitHub en primer lugar con 110 publicaciones en todo el período.

![Informe que clasifica los dominios de Hacker News por publicaciones distintas en los diez primeros puestos durante todo el período](../public/readme/hn-report.png)

<details>
<summary>🧠 Ver el criterio de clasificación en la base de conocimiento del proyecto</summary>

![Definición del proyecto Hacker News Rankings para contar publicaciones distintas y clasificar dominios](../public/readme/hn-knowledge.png)

</details>

**¿Siguen en cabeza los mismos dominios en la última semana?** Abre el SQL del gráfico desde el informe y limita el intervalo a los últimos siete días del conjunto de datos. Conserva el criterio de recuento y vuelve a ejecutar la consulta para ver cuántas publicaciones tuvo cada dominio.

![Editor SQL con el filtro de los últimos siete días y la nueva clasificación por dominio](../public/readme/hn-sql.png)

**Actualiza el informe con los nuevos resultados.** GitHub sigue en cabeza con 19 publicaciones. La BBC, quinta en el período completo, sube al segundo puesto en la última semana con 5 publicaciones. Así queda el gráfico en el mismo informe.

![Informe actualizado con GitHub en primer lugar y la BBC en segundo en los últimos siete días](../public/readme/hn-updated.png)

¿Cuáles fueron esas cinco publicaciones de la BBC? Selecciona **Continuar análisis** en el informe para volver a **Work** y preguntárselo al agente con el informe a la vista.

<details>
<summary>Ver la pregunta de seguimiento en Work</summary>

![En Work se escribe la pregunta sobre las publicaciones de la BBC a la izquierda y se ve el informe a la derecha](../public/readme/hn-work.png)

</details>

<a name="primeros-pasos"></a>

## 🚀 Primeros pasos

🍺 En **macOS** puedes instalar Dory con Homebrew.

```bash
brew install dorylab/dory/dory
```

Para **macOS y Windows**, también puedes [descargar el instalador](https://github.com/dorylab/dory/releases). Abre Dory, selecciona **Probar Dory sin una cuenta** en la pantalla de inicio de sesión y añade una conexión a una base de datos.

Ejecuta tu primera consulta en el espacio de trabajo SQL o elige una fuente de datos en Work y hazle al agente una pregunta que normalmente responderías con SQL. Si tu equipo tiene una definición propia para una métrica, añádela a la base de conocimiento del proyecto.

### Bases de datos compatibles

| Tipo | Bases de datos o servicios |
| --- | --- |
| PostgreSQL y servicios alojados | <img src="../apps/web/public/images/logos/postgresql.svg" alt="" width="18" height="18" /> PostgreSQL ✅<br><img src="../apps/web/public/images/logos/neon.svg" alt="" width="18" height="18" /> Neon ✅<br><img src="../apps/web/public/images/logos/supabase.svg" alt="" width="18" height="18" /> Supabase ✅ |
| Familia MySQL | <img src="../apps/web/public/images/logos/mysql.svg" alt="" width="18" height="18" /> MySQL ✅<br><img src="../apps/web/public/images/logos/mariadb.svg" alt="" width="18" height="18" /> MariaDB ✅ |
| Bases de datos analíticas y almacenes de datos | <img src="../apps/web/public/images/logos/clickhouse.svg" alt="" width="18" height="18" /> ClickHouse ✅ (integración avanzada)<br><img src="../apps/web/public/images/logos/duckdb.svg" alt="" width="18" height="18" /> DuckDB ✅<br><img src="../apps/web/public/images/logos/snowflake.svg" alt="" width="18" height="18" /> Snowflake ✅ |
| SQLite y servicios alojados | <img src="../apps/web/public/images/logos/sqlite.svg" alt="" width="18" height="18" /> SQLite ✅<br><img src="../apps/web/public/images/logos/cloudflare.svg" alt="" width="18" height="18" /> Cloudflare D1 ✅ |
| Otras bases de datos relacionales | <img src="../apps/web/public/images/logos/sqlserver.svg" alt="" width="18" height="18" /> SQL Server ✅<br><img src="../apps/web/public/images/logos/oracle.svg" alt="" width="18" height="18" /> Oracle ✅ |

## ✨ Un espacio de trabajo para el SQL de cada día

Usa Dory como cliente SQL para explorar esquemas, escribir consultas y revisar resultados. Al abrir una consulta desde un informe, puedes seguir trabajando en el mismo editor.

![Explorador de bases de datos, editor SQL con pestañas y resultados de una consulta en Dory](../public/actions.png)

| Tarea | Qué puedes hacer en Dory |
| --- | --- |
| Explorar una base de datos | Examina tablas, columnas y otros objetos. Consulta las claves primarias y externas y las relaciones entre esquemas en el diagrama. |
| Escribir consultas | Edita SQL en varias pestañas. Pide al asistente de IA que explique, reescriba o corrija una consulta teniendo en cuenta el esquema. |
| Analizar resultados | Revisa varios conjuntos de resultados, busca y filtra filas, crea gráficos o exporta los datos. |
| Reutilizar consultas | Consulta el historial de ejecución, guarda las consultas frecuentes y abre las pestañas SQL y los resultados que haya dejado el agente. |

<details>
<summary>Ver el diagrama del esquema y las herramientas de ClickHouse</summary>

Puedes buscar tablas, filtrar por esquema, mostrar solo las columnas que son claves y exportar el diagrama en PNG o SVG.

![Diagrama del esquema con las columnas y las relaciones entre tablas](../public/schema-graph.png)

En ClickHouse puedes revisar consultas lentas, errores, latencia y volumen de consultas por unidad de tiempo. Filtra la actividad por usuario o base de datos y administra usuarios, roles y permisos en todo el clúster.

![Panel de ClickHouse con la actividad de las consultas y su latencia](../public/monitor-overview.png)

</details>

<a name="conectar-un-agente-externo"></a>

## 🔗 Conectar un agente externo

Codex CLI, Claude Code y otros clientes compatibles con MCP pueden usar las conexiones que ya has configurado en Dory. El agente puede explorar esquemas, leer consultas guardadas, ejecutar SQL de solo lectura y dejar consultas en tu espacio de trabajo de escritorio para que las abras.

1. En Dory Desktop, ve a **Configuración → MCP** y enciende el interruptor **Activar**.
2. Copia la dirección MCP local que aparece allí. Los comandos de abajo usan la dirección predeterminada.
3. Ejecuta los comandos de tu cliente.

**Codex CLI**

```bash
codex mcp add dory --url http://127.0.0.1:3318/api/mcp
codex mcp list
```

**Claude Code**

```bash
claude mcp add --transport http dory http://127.0.0.1:3318/api/mcp
claude mcp list
```

Prueba a pedirle al agente: «Muéstrame las conexiones disponibles en Dory, deja que elija una y enséñame qué tablas contiene».

**🧩 Dory Agent Skill (opcional).** Instala esta guía para que el agente sepa usar las herramientas de Dory. Para consultar una base de datos, también necesita una conexión MCP.

```bash
npx skills add https://github.com/dorylab/skills --skill dory
```

Para usar la CLI de forma independiente, ejecutarla sin interfaz gráfica o conectarla a un despliegue web existente, consulta la [guía de MCP](./mcp.md) y la [documentación de la CLI](../packages/cli/README.md).

## ⚙️ Alojamiento propio y almacenamiento de datos

Dory Desktop guarda en tu equipo los datos del espacio de trabajo, como las pestañas SQL y las consultas guardadas. En un despliegue propio con Docker Compose, estos datos se almacenan en la base de datos PostgreSQL del despliegue. El proveedor de modelos configurado para el espacio de trabajo o el despliegue procesa las solicitudes de IA.

Desde la raíz del repositorio, copia el archivo de configuración, introduce tus claves y contraseñas e inicia los servicios.

```bash
cp docker-compose.env.example .env
# Edita .env y sustituye los secretos y contraseñas de ejemplo.
docker compose up -d
```

Con `DORY_AI_PROVIDER` puedes elegir OpenAI, Anthropic, Google Gemini, Qwen, xAI o un servicio compatible con la API de OpenAI. La [guía de alojamiento propio](https://www.getdory.dev/docs/deploy/self-hosting) detalla los pasos de despliegue y las variables de entorno.

## 🤝 Proyecto y comunidad

[Sitio web](https://www.getdory.dev) · [Conector de GitHub para la base de conocimiento](./github-knowledge-connector.md) · [🗺️ Hoja de ruta](../ROADMAP.md) · [Foro de discusión](https://github.com/dorylab/dory/discussions) · [Guía de contribución](./contributing.md)

📄 Dory es de código abierto y se distribuye con la [licencia Apache-2.0](../LICENSE).
