# Kyro — guía para agentes de código

Membrana MCP-nativa entre agentes de IA y el mundo: intercepta acciones
irreversibles y las retiene hasta aprobación humana. Everything is a plugin —
el núcleo no privilegiado es mínimo: envelope, gateway, máquina de estados,
superficie.

## Infraestructura de desarrollo

- `.agents/directives/construccion.md` — **léelo antes que nada**: orden de
  trabajo, invariantes de membrana no negociables, seguridad y estilo.
- `.agents/agents/` — `kyro-sentinel` (revisión de seguridad obligatoria en
  cambios de intercepción/ejecución/fingerprint/proyección/estados) y
  `e2e-runner` (verificación end-to-end con evidencia fresca).
- `.agents/skills/` — skills de proyecto: `kyro-protocol-evolution`
  (versionado del contrato), `kyro-threat-model` (modelo de amenazas —
  diseño incompleto sin él), `kyro-mcp-gateway` (patrones del gateway),
  `kyro-testing-contracts` (golden vectors, propiedades, tests de amenaza).

## Dónde están las cosas

- `packages/protocol/` — `@kyro/protocol`: envelope de actionable items,
  canonicalización JSON, fingerprint sha256, validadores estrictos.
  Tipos TS puros consumidos como source (`main: ./src/index.ts`), sin build.
- `specs/` — los contratos de diseño. **El código implementa specs, no al
  revés**: si el código diverge de la spec, o se corrige el código o se
  versiona una spec nueva — nunca divergencia silenciosa.
  - `specs/protocol/001-actionable-item-envelope.md`
  - `specs/gateway/002-gateway-interception-flow.md`

## Verificación

```
yarn typecheck   # debe pasar siempre — strict + exactOptionalPropertyTypes
yarn test        # vitest
yarn lint
yarn format      # prettier antes de commit
```

## Reglas del proyecto

- **Español en comentarios, specs y docs** — código e identificadores en inglés.
- Todo mensaje de protocolo lleva `v: 1` — con versión desconocida o shape
  inexacto se rechaza entero: los validadores devuelven null, nunca lanzan,
  nunca parsean a medias.
- El núcleo **nunca hardcodea kinds ni integraciones**: ni enum de servicios,
  ni un archivo por upstream. Todo servidor MCP es upstream genérico; todo
  kind de item es string abierto con render genérico (title/body/fields).
- **Fail-closed para irreversible/external, fail-open para reads** — la
  membrana que falla abierta en lo irreversible no es membrana.
- Nada irreversible cruza sin aprobación humana con fingerprint verificado.
  Ejecución exactly-once: un item aprobado ejecuta una sola vez; re-propuesta
  es item nuevo, nunca resurrección.
- El núcleo del gateway **no razona** — no hay LLM embebido en la ruta de
  intercepción. Clasifica por reglas y consulta políticas como plugins.
- `dedupKey` y `fingerprint` son conceptos distintos y no intercambiables:
  dedup agrupa reintentos del agente, fingerprint protege integridad
  anti-TOCTOU.
- Nunca commitear secretos. Los payloads pueden contener contenido sensible:
  no loggearlos en texto plano fuera del boundary.
- Campos desconocidos en mensajes v1 se ignoran (extensión forward); el shape
  de los conocidos es exacto.

## Convenciones heredadas del ecosistema

- Yarn 4 workspaces (apps/_, packages/_), TS strict con
  `exactOptionalPropertyTypes` y `noUncheckedIndexedAccess`.
- Packages sin build step: consumir TS source directo.
- vitest para tests, junto al código (`src/*.test.ts`).


## Regla global de rendimiento

**0% de consumo cuando la isla no está activa es ley permanente** — el estándar de Coucou ("0 % CPU when the island is hidden") adoptado como regla del proyecto:

- Toda animación infinita debe pausarse en estado `dormant` (minimizada + sin pendientes + sin hover). Revisar `#island.dormant` en styles.css antes de añadir cualquier `@keyframes` nuevo: si corre siempre, entra en la lista de pausa
- Nada de polling agresivo: sondeos mínimos de 30s y solo en la superficie que los necesita (la ventana de config no conecta al daemon en absoluto)
- `mousemove` y eventos de alta frecuencia siempre con throttle rAF
- `backdrop-filter` no se usa en la ventana real: no hay nada detrás dentro del webview — es costo de compositor sin beneficio
- Ventanas ocultas no gastan: cerrar = ocultar (playbook Coucou), y las páginas ocultas no deben correr timers de animación
- Medir antes de creer: CPU en idle se valida con PowerShell Get-Process en cualquier PR que toque la isla

## Integraciones nativas — Rust primero, siempre

Regla de arquitectura (decision del usuario): cualquier capacidad que el
webview no pueda hacer se implementa en Rust directamente, no se fuerza
desde el frontend. El webview es solo la cara; el sistema nativo es Rust.

Ya vigentes bajo esta regla:
- tracking global del cursor (hilo GetCursorPos — los ojos siguen al usuario
  por todo el escritorio)
- ventana de config nativa pre-creada oculta (playbook Coucou)

Candidatas naturales del roadmap: hotkeys globales, deteccion de ventana
activa/focus, monitoreo de clipboard, watchers de filesystem, presencia/
idle del usuario, bandeja de sistema, notificaciones nativas.

Corolario: si una feature parece necesitar un hack del webview, esa es la
senal de que pertenece a Rust. El costo de compile se paga una vez; el
hack se paga siempre.
