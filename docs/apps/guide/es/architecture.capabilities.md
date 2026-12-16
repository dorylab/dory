# Protocolo de capacidades

Envía el nombre del método y un valor JSON conforme a `input`. El host vincula la aplicación, página, conexión, usuario y organización. Comprueba operaciones anidadas y revisa la sesión antes de devolver resultados.

Usa `ctx.data.query` con una vista configurada o `ctx.data.scan` con el controlador activo. Procesa en orden avances, fragmentos y el resultado validado. Cancela con `AbortController`. Un error o la revocación termina la llamada. Antes de reintentar una escritura comprueba la idempotencia.

[backend.permissions](backend.permissions.md) · [backend.streaming](backend.streaming.md) · [backend.queries](backend.queries.md)
