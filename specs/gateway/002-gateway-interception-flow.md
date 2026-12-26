# 002 — Flujo de intercepción del gateway MCP

**Estado**: aprobada como diseño base · **Depende de**: protocol/001 (envelope)

## 1. Posición arquitectónica

```
agentes (openclaw, devin, claude code, muse…)
      │  MCP estándar — el gateway ES un servidor MCP para ellos
      ▼
┌─────────────────────────────────────────────┐
│  kyro-gateway                                │
│  · router + namespacing                      │
│  · clasificador de riesgo (3 capas)          │
│  · máquina de estados de pendientes          │
│  · ejecutor post-aprobación                  │
│  · bus de superficies (envelope spec 001)    │
└─────────────────────────────────────────────┘
      │  MCP estándar — el gateway ES un cliente MCP de ellos
      ▼
upstreams (gmail-mcp, google-calendar-mcp, signal-mcp, nous, transcript-notes-mcp…)
```

El gateway es un **proxy MCP nativo en ambas direcciones**. Los agentes no
configuran los upstreams directamente: configuran a Kyro como su único servidor
MCP y Kyro agrega el resto. Los upstreams no saben que Kyro existe — no
requieren cooperación ni modificación. Esa es la propiedad que hace universal
al diseño: **cualquier servidor MCP, presente o futuro, queda tras la membrana
sin escribir una línea de integración bespoke** (la trampa de Coucou: un
archivo Swift por servicio).

## 2. Namespacing

Las tools upstream se exponen al agente namespaced: `gmail__send_message`,
`calendar__insert_event`. El servidor meta `kyro` (sin namespace, propio del
gateway) expresa la interfaz de introspección: `kyro_check_status`,
`kyro_list_pending`, `kyro_cancel`. Colisiones de nombre entre upstreams son
imposibles por construcción.

## 3. Clasificación de riesgo en tres capas

Toda tool queda clasificada en una de cuatro clases. La clasificación se
resuelve en cascada — la primera capa que decide gana:

| capa                 | fuente                                                                                 | naturaleza                                                           |
| -------------------- | -------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| 1. manifiesto        | config del usuario por upstream/tool                                                   | explícita, siempre gana                                              |
| 2. política dinámica | plugins de política consultables (p.ej. censores de Nous vía `verificar_accion`)       | contextual — puede escalar, nunca degradar por debajo del manifiesto |
| 3. anotaciones MCP   | `readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint` de la propia tool | baseline automático, zero-config                                     |

Las clases:

- **`read`** — sin efectos (readOnlyHint). Pasa transparente.
- **`reversible`** — efectos deshacibles (destructiveHint=false,
  idempotentHint=true, openWorldHint=false). Pasa y opcionalmente emite
  notice post-ejecución — _transparencia de lo autónomo_.
- **`irreversible`** — efectos no deshacibles pero internos (destructiveHint=true).
  Hold por defecto, aunque la política puede admitir excepciones.
- **`external`** — sale del boundary del usuario: llega a terceros, público o
  dinero (openWorldHint=true). **Siempre hold** — no existe configuración que
  lo degrade. Email a clientes, posts públicos, pagos: el núcleo no negocia.

Las anotaciones MCP como baseline son la decisión de diseño central: el
estándar ya describe peligrosidad de tools, y Kyro lo aprovecha en vez de
inventar un registro paralelo. Donde las anotaciones faltan o mienten
(muchos servers no las declaran o las declaran mal), el manifiesto del usuario
corrige — capa 1 existe precisamente porque las anotaciones no son confiables
en la práctica.

## 4. El flujo de una tool call interceptada

1. **Recepción** — el agente invoca `gmail__send_message` en el gateway.
2. **Resolución de ruta** — upstream `gmail`, tool original `send_message`.
3. **Clasificación** (cascada §3) — supongamos `external`.
4. **Retención** — el gateway materializa un ApprovalItem (spec 001):
   fingerprint del payload exacto, holdReason legible ("envío a destinatario
   externo"), expiresAt según política de clase, dedupKey para colapsar
   reintentos.
5. **Respuesta inmediata al agente** — la tool call **no bloquea**. Retorna un
   resultado estructurado de error de negocio:
   ```
   {status: "pending_approval", itemId, expiresAt,
    message: "Retenido para aprobación humana. Consulta kyro_check_status."}
   ```
6. **Surfacing** — el item se publica a las superficies conectadas vía
   SurfaceEvent upsert (isla, Signal, CLI — cada una suscrita al bus).
7. **Resolución humana** — llega un DecisionMessage. El gateway verifica:
   - approve → echo de fingerprint == fingerprint retenido, item en pending,
     no expirado → transiciona y ejecuta.
   - deny → transiciona a denied con note.
8. **Ejecución** — el gateway invoca el payload retenido exacto contra el
   upstream (jamás una re-lectura de lo que el agente pidió: lo retenido ES lo
   aprobado). Resultado → executed, o failed con el error upstream.
9. **Feedback al agente** — cuando el agente consulte `kyro_check_status`
   (o en su próxima interacción), recibe el outcome: executed con resultado, o
   denied **con el note del humano**. El note es el canal educativo.

## 5. Por qué no bloquear al agente — divergencia deliberada de Coucou

Coucou responde PermissionRequests sincrónicamente con budget de ~110s — tiene
sentido para permisos de código que el humano resuelve en segundos mientras
trabaja. Las life-ops no: un email puede esperar horas a la decisión correcta,
y un agente colgado horas es un agente muerto. Por eso el modelo de Kyro es
**asíncrono por diseño**:

- El agente recibe `pending_approval` como resultado terminal de su tool call
  y sigue su vida — puede hacer otras cosas, cerrar su turno, o informar
  "queda pendiente de tu aprobación".
- La ejecución ocurre fuera de banda cuando el humano decide, sin agente
  esperando.
- Los agentes que quieren reaccionar al outcome pueden poll `kyro_check_status`;
  los que no, simplemente no lo hacen — el humano ya sabe, porque él decidió.

El costo honesto: el agente no puede encadenar "envié el email y luego…" en el
mismo turno. Es el precio correcto — esa cadena es exactamente lo que la
membrana existe para interrumpir.

## 6. Postura de fallo: fail-open para reads, fail-closed para el resto

- **read/reversible** — si la política dinámica no responde o el clasificador
  falla: pasa. La disponibilidad del trabajo del agente manda; nunca bloquear
  lo inocuo.
- **irreversible/external** — si cualquier parte de la cadena de clasificación
  falla: **hold**. Un borrador atascado es un inconveniente; un envío no
  aprobado es una violación de la promesa del producto. La membrana que falla
  abierta no es membrana.
- **upstream caído en ejecución post-aprobación** — el item transiciona a
  failed con el error; jamás reintento automático silencioso de una acción
  externa (podría ejecutar dos veces). El humano decide re-aprobar.

## 7. Garantía exactly-once

Un ApprovalItem ejecuta **exactamente una vez**: la transición a `executing`
es atómica y terminal-ward — ningún camino permite re-ejecutar el mismo item.
Re-aprobación de algo expirado o fallido implica un item nuevo (el agente
re-propone), nunca resurrección. La dedup de reintentos del agente colapsa
propuestas idénticas _mientras el item sigue pending_; una vez resuelto, una
nueva propuesta idéntica es un item nuevo — deliberadamente: el humano debe
poder decir "sí otra vez" o "ya no".

## 8. Superficies como plugins renderers

Las superficies se suscriben al bus de SurfaceEvents (spec 001) y emiten
DecisionMessages. Nada más. Son renderers tontos y reemplazables:

- **isla** (futura app desktop) — la superficie ambiental glanceable
- **Signal** (signal-mcp ya bidireccional en el ecosistema) — aprobación móvil
  con proyección redacted: el cuerpo del email no sale del boundary, el
  aprobador ve destinatario/asunto/resumen y el fingerprint aplica al payload
  completo retenido — aprobar por Signal es aprobar lo retenido, no lo proyectado
- **CLI** — superficie de depuración y uso headless

Proyección redacted: es responsabilidad del adaptador de superficie declarar
qué campos son seguros de exportar. El envelope transporta todo dentro del
boundary; la membrana de información hacia superficies externas es un filtro
del adaptador, configurado por kind.

## 9. Auditoría

Toda intercepción, resolución y ejecución queda en el log append-only del
gateway: quién propuso, qué se retuvo, quién decidió, en qué superficie, qué
respondió el upstream. Destino natural de la proyección semántica: eventos en
Nous — la memoria 4D del ecosistema recuerda qué se aprobó y qué se negó, y el
feedback acumulado de denegaciones es exactamente la materia prima para
calibrar la política futura (y para que los censores aprendan). La auditoría
no es telemetría: es local, del usuario, y hacia su propia memoria.

## 10. Lo que el gateway NO hace (límites explícitos)

- **No razona**. No hay LLM embebido en el núcleo del gateway. Clasifica por
  reglas y consulta políticas; la inteligencia vive en los agentes (que se
  conectan a través de él) y en los plugins de política. Un núcleo que razona
  es un núcleo impredecible — exactamente lo que no debe ser la membrana.
- **No es observador pasivo** (divergencia de Coucou/TwoCode): no espía
  terminales ni parsea output — es el punto de paso obligado por construcción
  MCP. Lo que no pasa por él simplemente no existe para los agentes conectados.
- **No retiene reads** — el costo de latencia en lectura debe ser el de un
  proxy transparente; la membrana pesa solo donde el riesgo existe.
