# Kyro R2 — 30 rondas: performance + features nuevas

Segunda temporada del maratón. Cada ronda es implementable y verificable por sí
sola. Las de performance exigen benchmark antes/después — sin número no hay ronda.

## Performance (P1-P10)

| #   | Ronda                                                             | Hipótesis a medir               |
| --- | ----------------------------------------------------------------- | ------------------------------- |
| P1  | Ring buffer en ItemStore — resolved items con capacidad acotada   | memoria flat en trays largos    |
| P2  | SSE diff-frames — upsert solo campos mutados, no item completo    | bytes/item −60%                 |
| P3  | Memoización de fingerprint por canonical string                   | hold path 164μs → <80μs         |
| P4  | Snapshot comprimido (dedup de kind/origin repetidos)              | hidratación inicial más rápida  |
| P5  | Persistencia con write-coalescing — debounce 250ms en ráfagas     | I/O −90% bajo stress            |
| P6  | Virtual scrolling en la isla — render solo visible                | 200+ items sin lag              |
| P7  | Canonicalización zero-copy con keys internadas                    | canonicalJson large ×2          |
| P8  | Cache de clasificación por (server,tool,hash de anotaciones)      | intercept re-clasificado gratis |
| P9  | list_tools de upstream con TTL cache + invalidación por reconnect | boot −1 roundtrip por upstream  |
| P10 | Extracción de fields cacheada por fingerprint                     | re-proyección sin recomputar    |

## Features (F1-F20) — las creativas

| #   | Feature                                                                                                             | Por qué es poderosa                                                                                  |
| --- | ------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| F1  | **Autonomía acotada**: "aprueba este agent+kind por 1h" — trust grant temporal con audit                            | el gradiente de autonomía hecho gesto: no es todo-o-nada                                             |
| F2  | Decisión en lote — multi-select approve/deny en la bandeja                                                          | 15 pendientes de un mismo burst = 1 gesto                                                            |
| F3  | **Snooze** — posponer item 15m/1h, vuelve a aparecer                                                                | gestión de atención real, no binaria                                                                 |
| F4  | Agrupación por burst — calls del mismo agente en ventana de 30s colapsan en una card de "intención de sesión"       | la bandeja muestra propósitos, no llamadas                                                           |
| F5  | Deny con quick-chips — tono/timing/destinatario/contenido                                                           | el feedback al agente se vuelve estructurado y aprendible                                            |
| F6  | **Edit-before-approve** — editar argumentos en la isla, fingerprint recomputado sobre lo editado                    | el humano corrige en vez de rechazar — la membrana como editor, no solo juez. LA feature diferencial |
| F7  | Voz — aprobación por nota de voz Signal con transcript (fase 2)                                                     | aprobar caminando                                                                                    |
| F8  | Digest matutino — notice con lo auto-ejecutado en la noche                                                          | confianza por transparencia agregada                                                                 |
| F9  | Risk heat visual — borde de card coloreado por clase (external=rojo suave)                                          | la clase de riesgo se percibe sin leer                                                               |
| F10 | **Reglas desde la isla** — "siempre permitir notion.create_page en Bitácora/*" crea regla de manifiesto con un clic | la política se escribe usándola — el sistema aprende el gradiente del usuario                        |
| F11 | Reputación de agente — approval-rate por agent+kind, visible, detecta drift                                         | el historial de juicios se vuelve señal                                                              |
| F12 | Ventana de arrepentimiento — 5s undo para ejecutados reversibles                                                    | el error humano también tiene membrana                                                               |
| F13 | Presencia — qué agentes están conectados ahora mismo, en la cabecera                                                | la isla muestra el enjambre vivo                                                                     |
| F14 | Quiet hours — reversible sigue ejecutando pero notices se batchan al despertar                                      | la noche no interrumpe, la mañana informa                                                            |
| F15 | **Emergency brake** — un clic retiene TODO lo pendiente y futuro hasta release                                      | el botón de pánico es requisito de confianza                                                         |
| F16 | Notas del humano en items — anotación privada en cualquier item                                                     | memoria de por qué decidiste                                                                         |
| F17 | **Diff view en fingerprint mismatch** — mostrar QUÉ cambió entre lo visto y lo retenido                             | el ataque/error se vuelve visible y educativo — único en el espacio                                  |
| F18 | Canal webhook — POST resolutions a URL configurable                                                                 | integración zero-código con n8n/zapier casero                                                        |
| F19 | Endpoint /metrics — contadores prometheus-ish del daemon                                                            | observabilidad de la membrana misma                                                                  |
| F20 | Manifiesto de descubrimiento de canales — .well-known para plugins de terceros                                      | el ecosistema se vuelve plataforma                                                                   |

## Orden de ejecución sugerido (valor/riesgo)

1. **F6 edit-before-approve** — la más diferencial del espacio entero; toca envelope (campo `edited` en decision) + fingerprint + UI
2. **F1 autonomía acotada** — el gradiente era visión desde el día uno; requiere grants en el engine + audit
3. **P5 write-coalescing + P3 memo fingerprint** — quick wins medibles
4. **F15 emergency brake** — pequeña en código, enorme en confianza
5. **F17 diff view** — complemento natural de F6
6. Resto en orden de la tabla

## Invariantes que NINGUNA ronda puede romper

- exactly-once, fail-closed, payload-derived, echo de fingerprint — se verifican
  en cada ronda que toque engine o envelope
- F6 NO es loophole: lo editado es un payload NUEVO con fingerprint NUEVO — el
  humano firma exactamente lo editado, y el diff queda en audit
- F1 jamás aplica a clase external — el manifiesto es floor, siempre

## Estado

⏳ programa diseñado — ejecución arranca en sesión fresca (contexto completo)
