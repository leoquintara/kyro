# Kyro

**κῦρος** — autoridad, validez. La acción de un agente solo tiene kyros cuando
tú la ratificas.

Kyro es la membrana entre tus agentes de IA y el mundo: un gateway MCP-nativo
que intercepta las acciones irreversibles — enviar emails, crear eventos,
mover notas, publicar, pagar — y las retiene hasta tu aprobación explícita,
surfacing ambiental de lo que tus agentes quieren hacer en tu nombre.

Hermano conceptual de Nous (la memoria 4D del
ecosistema): **Nous recuerda, Kyro valida.**

## Por qué existe

Los agentes de IA ya redactan emails, agendan juntas y organizan notas. La
pregunta no es si actuarán en tu nombre — es **quién aprueba qué**. Las
herramientas actuales o bloquean todo (el agente no sirve) o dejan pasar todo
(el humano no duerme). Kyro es el punto medio arquitectónico: nada irreversible
cruza al mundo sin tu clic, y todo lo reversible pasa transparente con
notificación posterior.

## Filosofía: everything is a plugin

Siguiendo la disciplina de deepseek-harness, el núcleo es mínimo y no privilegiado:

1. **El contrato del envelope** (`packages/protocol`) — thin contract, no acopla
2. **El host/gateway MCP** — plumbing de conexiones e intercepción
3. **La máquina de estados de aprobación** — fingerprint, expiración, exactly-once
4. **La superficie ambiental** — el cuerpo del producto (futura isla desktop)

Todo lo demás es plugin: los servidores MCP upstream (Gmail, Calendar, Nous,
transcript-notes, cualquiera — sin integración bespoke), las políticas de
clasificación (los censores de Nous son un plugin consultable), las superficies
(isla, Signal, CLI — renderers tontos reemplazables), los agentes mismos.

## Diferencias con el espacio (Coucou, TwoCode)

|               | Coucou / TwoCode                 | Kyro                                            |
| ------------- | -------------------------------- | ----------------------------------------------- |
| Dominio       | supervisión de agentes de código | membrana de life-ops (email, calendario, notas) |
| Mecanismo     | observador de hooks/terminales   | punto de paso obligado — proxy MCP              |
| Integraciones | un archivo bespoke por servicio  | cero — cualquier MCP es upstream sin saberlo    |
| Aprobación    | síncrona (budget ~110s)          | asíncrona — el agente no se cuelga esperando    |
| Política      | niveles fijos en la app          | gradiente consultable — plugins de política     |

## Estructura

```
packages/protocol   envelope de actionable items, canonicalización, fingerprint (spec 001)
packages/gateway    engine de intercepción, clasificador 3 capas, transporte MCP (spec 002)
packages/channel-cli canal CLI de referencia (spec 003)
specs/              contratos y diseño — el código implementa specs, no al revés
docs/               documentación de producto
apps/               (futuro) shell desktop Tauri — la isla
.agents/            infraestructura de desarrollo: directives de construcción,
                    agentes de proyecto (kyro-sentinel, e2e-runner), skills de
                    dominio (threat-model, protocol-evolution, mcp-gateway, testing)
```

## Estado

**El corazón ya late**: gateway MCP implementado y probado end-to-end —
intercepción real sobre el SDK oficial, clasificación en tres capas,
retención con fingerprint, ejecución exactly-once tras aprobación, y canal
CLI de referencia funcionando. 69 tests verdes incluyendo las pruebas de
amenaza del threat model (TOCTOU, carrera entre canales, expiry bypass).

```
packages/protocol     envelope de actionable items + fingerprinting (spec 001)
packages/gateway      engine de intercepción + transporte MCP real (spec 002)
packages/channel-cli  canal de referencia — spec 003 en ejecución
```

Siguiente: canal Signal (el canal externo con proyección redacted), daemon
de producción con upstreams reales (Gmail, Calendar), y la isla desktop.

## Desarrollo

```
yarn install
yarn typecheck   # estricto — exactOptionalPropertyTypes, noUncheckedIndexedAccess
yarn test        # vitest
yarn lint
```
