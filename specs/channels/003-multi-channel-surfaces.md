# 003 — Sistema multi-canal de superficies

**Estado**: aprobada como diseño base · **Depende de**: protocol/001, gateway/002
**Inspiración**: el modelo de canales de OpenClaw/Hermes — el asistente vive en
los canales donde vive el humano, no en una app que hay que recordar abrir.

## 1. Qué es un canal

Un canal es un **adaptador bidireccional de superficie**: proyecta items hacia
el humano (outbound) y recolecta decisiones (inbound). Los canales son plugins
reemplazables que implementan un contrato mínimo — el núcleo no conoce Signal
ni Telegram ni la isla; conoce `Channel`.

La familia de canales de referencia:

| canal                      | clase    | decisiones          | notas de denegación | texto rico |
| -------------------------- | -------- | ------------------- | ------------------- | ---------- |
| `cli`                      | internal | sí                  | sí                  | no         |
| `signal`                   | external | sí                  | sí                  | parcial    |
| isla desktop (futuro)      | internal | sí                  | sí                  | sí         |
| telegram/whatsapp (futuro) | external | sí                  | sí                  | parcial    |
| email-digest (futuro)      | external | no — solo surfacing | —                   | sí         |

## 2. El contrato

```ts
interface Channel {
  readonly id: string; // 'cli', 'signal' — único por instancia
  readonly securityClass: 'internal' | 'external';
  readonly capabilities: {
    decisions: boolean; // puede recolectar approve/deny — si no, es surfacing puro
    notes: boolean; // puede recolectar note de denegación
    richText: boolean; // renderiza markdown — si no, proyección plain-text
  };
  start(sink: DecisionSink): Promise<void>; // el canal recibe el punto de entrada de decisiones
  publish(event: SurfaceEvent): Promise<void>; // el bus empuja upsert/remove/snapshot
  stop(): Promise<void>;
}
```

`DecisionSink` es la única vía de entrada de decisiones: el canal valida al
aprobador por su propio mecanismo y **atestigua** — el `DecisionMessage` que
emite ya lleva la identidad verificada por el canal. El gateway confía en la
atestiguación porque los canales son componentes internos privilegiados
(boundary explícito, §6).

## 3. Una sola bandeja, muchos renderers

La coherencia UX no es componible — la disciplina del núcleo:

- **El bus es el único punto de verdad**: un item tiene un ciclo de vida en el
  gateway y todos los canales reciben el mismo stream de SurfaceEvents.
- Cuando un item se resuelve en un canal, **todos** reciben el upsert con el
  estado terminal — ningún canal ofrece botones de aprobar sobre algo ya
  decidido. La carrera entre dos canales se resuelve en el store del gateway
  (transición atómica): el segundo approve es no-op con evidencia visible
  ("ya resuelto en cli hace 2 min").
- Canales caídos no acumulan deuda infinita: al reconectar reciben `snapshot`
  del estado actual, no el historial — la bandeja es el presente, no el feed.

## 4. Proyección redacted — la membrana de información

Los canales `external` sacan información del boundary de confianza hacia
servicios de terceros (Signal como transporte cifrado pero servidor intermedio,
etc.). La proyección es **whitelist por kind, default-deny**:

```ts
projection: {
  'email.send':     { title: true, fields: ['Para', 'Asunto'], body: false },
  'calendar.create':{ title: true, fields: '*', body: false },
  // unknown kinds — default conservador:
  '*':              { title: false, fields: [], body: false }
}
```

- Un kind sin configurar proyecta solo: kind, origen (agente+server), y tiempo
  de expiración — "tienes un pendiente de tipo X de agente Y, abre la isla".
- `title` puede filtrar información (el asunto puede ir en el título) — por eso
  es parte de la whitelist, no gratis.
- `body` casi nunca sale: es donde vive el contenido sensible.
- La decisión sigue aplicando al payload completo retenido en el gateway —
  aprobar por Signal es aprobar lo retenido; la proyección es evidencia de
  presentación, no el objeto de la aprobación (ver invariante anti-TOCTOU:
  el echo de fingerprint viaja en el approve del canal igual que en la isla).

## 5. Autenticación del aprobador por canal

Cada canal define cómo autentica. La configuración declara la identidad
esperada y el canal rechaza todo lo demás:

- `signal`: solo mensajes desde el número exacto configurado del usuario.
  Cualquier otro origen se ignora — ni siquiera se responde el error.
- `cli`: el operador de la terminal — confianza de host local.
- isla: el usuario de la sesión de escritorio desbloqueada.

El `approver` atestiguado queda en el `resolution` del item — audit completo
de quién decidió en qué canal.

## 6. Los canales NO pasan por la membrana

El tráfico de los canales es plomería interna de Kyro: enviar el mensaje de
Signal con el pendiente **no es una acción de agente** y no se clasifica ni
retiene — de hacerlo el sistema se deadlockea trivialmente (aprobar por
Signal requeriría aprobar el envío de Signal). La membrana existe entre
agentes y mundo; los canales son parte de Kyro, dentro del boundary.

Corolario de seguridad: los canales son componentes privilegiados — un canal
comprometido puede aprobar. Por eso su superficie se minimiza: el contrato es
pequeño, no ejecutan payloads (eso es solo del gateway), y su configuración de
identidad es estática.

## 7. Registro y configuración

Los canales se instancian desde config declarativa:

```jsonc
{
  "channels": [
    { "type": "cli", "id": "cli" },
    {
      "type": "signal",
      "id": "signal",
      "config": { "recipient": "+52…", "upstream": "signal-mcp" },
    },
  ],
}
```

El `type` resuelve a una factory registrada — paquetes de canal se agregan
sin tocar el núcleo (`@kyro/channel-signal`, `@kyro/channel-telegram`…).
Canales que consumen un upstream MCP para su transporte (signal-mcp) lo hacen
por conexión directa interna, no a través del bus de intercepción.

## 8. Lo que los canales NO hacen

- No clasifican, no ejecutan, no ven payloads completos salvo clase internal.
- No inventan items — solo renderizan el stream del bus.
- No retienen estado de verdad — su estado es proyección efímera del store;
  un canal reiniciado reconstruye todo desde snapshot.
- No hablan entre sí — la coherencia es del bus, nunca de sincronía lateral.
