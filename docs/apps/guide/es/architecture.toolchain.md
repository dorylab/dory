# Especificación de herramientas

El Kit usa `backend.language` de `dory.config.json`. Solo se admite `typescript`. Otros lenguajes producen `UNSUPPORTED_BACKEND_LANGUAGE`.

El adaptador detecta requisitos, comprueba fuentes, genera el contrato, compila y enumera archivos vigilados. Zod se evalúa en el entorno aislado. El contrato usa un subconjunto de JSON Schema 2020-12 con `contractVersion: 1`. Representa enteros grandes como cadenas explícitas. Futuros compiladores podrán reutilizar el contrato y el generador de tipos.

[architecture.runtime](architecture.runtime.md) · [backend.generated](backend.generated.md) · [backend.contracts](backend.contracts.md)
