# kyro-mcp-gateway

Patrones de implementación del gateway MCP — la pieza que materializa la
spec 002. Aplícala al construir `packages/gateway` o cualquier upstream
adapter.

## Posición y SDK

El gateway es servidor MCP (hacia agentes) y cliente MCP (hacia upstreams)
simultáneamente. En TS: `@modelcontextprotocol/sdk` oficial — es la
implementación de referencia y la más mantenida; no reinventar framing,
handshake ni capability negotiation.

## Ciclo de vida de upstreams

- Cada upstream es un proceso/conexión con estado: `connecting | ready |
degraded | dead`. La tool discovery ocurre una vez en `ready` y se cachea —
  no se re-descubre por llamada.
- Upstream caído NO tumba al gateway ni a otros upstreams: el aislamiento
  entre upstreams es tan importante como el aislamiento del agente.
- stdio upstreams se spawnean con env mínima y cwd controlado — heredan
  credenciales del secret store del host, nunca de config en texto plano.
- Restart con backoff exponencial; tras N fallos el upstream queda `dead`
  y sus tools devuelven error explícito al agente — jamás hang silencioso.

## Namespacing

`{upstream}__{tool}` hacia el agente. Doble underscore literal — los nombres
MCP de tool permiten `[a-zA-Z0-9_-]`, así que el separador es inequívoco.
Upstream llamado `kyro` está reservado: es el meta-servidor propio
(`kyro_check_status`, `kyro_list_pending`, `kyro_cancel`).

## Taxonomía de errores hacia el agente

El agente es un lector sofisticado: los errores estructurados le enseñan a
comportarse. Distinguir siempre:

| clase                  | significado                     | el agente debería                       |
| ---------------------- | ------------------------------- | --------------------------------------- |
| `pending_approval`     | retenido, no es error           | informar al humano, seguir su vida      |
| `denied`               | el humano dijo no (+note)       | adaptarse — no re-proponer idéntico     |
| `policy_denied`        | la política lo prohíbe a priori | no reintentar nunca esa clase           |
| `upstream_unavailable` | upstream dead/degraded          | reintentar luego o degradar su plan     |
| `upstream_error`       | la tool falló al ejecutar       | reportar el error del upstream tal cual |
| `expired`              | la ventana de validez pasó      | re-proponer con contexto fresco         |

`denied` y `policy_denied` son clases distintas deliberadamente: el no del
humano es contextual y educable; el no de la política es estructural.

## Timeouts

- Reads/reversibles passthrough: timeout generoso pero finito (30s default) —
  un upstream colgado no cuelga al agente para siempre.
- Ejecución post-aprobación: sin retry automático de acciones `external`
  (exactly-once prima); el resultado upstream, sea éxito o error, queda
  registrado en el item.

## Lo que el gateway registra

Audit append-only por item: recepción, clasificación (y qué capa decidió),
retención, surfacing, decisión (canal, no contenido del note en logs),
ejecución, outcome. **Jamás** argumentos completos ni resultados con
contenido — fingerprints y metadata. La proyección semántica a Nous es
eventos de ciclo de vida, no contenido.

## Anti-patrones (vistos en el espacio)

- Un archivo/clase por upstream (la trampa Coucou de `SpotifyController.swift`
  por servicio) — el gateway trata todo upstream como config genérica.
- Bloquear la tool call esperando decisión humana — la aprobación es
  asíncrona por diseño (spec 002 §5).
- Cachear la clasificación por tool-call: la política dinámica se evalúa por
  llamada (el contexto cambia); lo cacheable es la capa de manifiesto/anotaciones.
