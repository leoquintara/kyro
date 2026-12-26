# 001 — Envelope de actionable items

**Estado**: aprobada como contrato base · **Versión de protocolo**: `v: 1`
**Implementación**: `packages/protocol/src/envelope.ts` (+ `canonical.ts`, `fingerprint.ts`)

## 1. Propósito

Kyro es la membrana entre los agentes y el mundo: las acciones de los agentes
pasan _a través de la mente_ del usuario antes de ejecutarse. El envelope de
actionable items es el **thin contract** que hace eso posible sin acoplar nada:

- El núcleo define **cómo se ve y se decide una cosa pendiente** — jamás qué
  cosas existen.
- Los plugins (servidores MCP upstream, agentes, superficies) existen por debajo
  y por encima del envelope sin conocerse entre sí.

Tres familias de mensajes, todas versionadas con `v: 1` obligatorio:

1. **ActionableItem** — la unidad de pendiente (lo que la superficie muestra)
2. **DecisionMessage** — la respuesta humana (superficie → gateway)
3. **SurfaceEvent** — el stream de estado (gateway → superficie)

Regla de parseo heredada de la práctica del ecosistema: mensajes con `v`
desconocida o shape inexacto se rechazan enteros — nunca se parsean a medias.

## 2. Los dos modos de item

El envelope es una unión discriminada por `mode`. Los dos modos existen porque
el gradiente de autonomía produce dos clases de surfacing:

### `approval` — la membrana propiamente dicha

Una acción clasificada como irreversible queda **retenida** hasta decisión
humana. El item carga el `payload` ejecutable exacto (server + tool +
arguments) y su `fingerprint`. Nada de esto es opcional: una aprobación sin
payload exacto no es una aprobación de nada.

Ciclo de vida:

```
pending ──approve──> approved ──> executing ──> executed   (terminal, exactamente una ejecución)
   │
   ├──deny──> denied          (terminal — note vuelve al agente)
   ├──timeout──> expired      (terminal — pasó expiresAt sin decisión)
   ├──cancel──> cancelled     (terminal — el agente retiró la acción)
   └──(tras approved) fallo upstream──> failed  (terminal)
```

### `notice` — surfacing puro

No ejecuta nada. Es la cara visible de todo lo que no requiere decisión pero sí
atención: intenciones de Nous que disparan, compromisos envejeciendo, y —
importante — la **notificación post-ejecución** de acciones reversibles que la
política dejó pasar autónomamente ("creé el evento de calendario" — ejecutado,
pero el humano debe poder enterarse). La transparencia de lo autónomo es lo que
hace seguro el gradiente.

```
active ──ack──> acknowledged   (humano lo vio)
       ──dismiss──> dismissed  (humano lo descartó sin leer en detalle)
       ──timeout──> expired
```

## 3. Decisiones de diseño y sus razones

### 3.1 La aprobación aplica al payload exacto — fingerprint anti-TOCTOU

El humano aprueba **lo que vio**. Si entre la presentación y el clic el agente
(o un retry, o un upstream comprometido) muta los argumentos, la aprobación no
debe cubrir la mutación. Por eso:

- El `fingerprint` es sha256 del canonical JSON del payload completo.
- El `approve` de la superficie **echo** el fingerprint de lo que mostró.
- El gateway ejecuta solo si fingerprint mostrado == fingerprint retenido.

Sin echo, una superficie podría aprobar a ciegas un item que nunca renderizó —
el echo convierte la aprobación en testimonio de lo mostrado.

### 3.2 Los kinds son abiertos, la presentación es genérica

`kind` sigue la convención `dominio.accion` (`email.send`, `calendar.create`,
`note.refine`, `reminder.fire`, `loop.aging`) pero el núcleo **no tiene un enum
de kinds**. Agregar un servidor MCP nuevo no exige release del núcleo — la
trampa que hace a Coucou depender de un `PillCatalog.swift` hardcodeado.

La presentación es genérica por construcción: `title` (una línea, lo visible en
la isla), `body` markdown opcional (detalle expandido) y `fields` como pares
label/value estructurados (Para:, Asunto:, Cuándo:). Las superficies renderizan
cualquier kind dignamente sin conocerlo. Plugins futuros pueden negociar
renderers ricos por kind, pero el fallback genérico es el contrato.

### 3.3 Expiración como protección contra contexto rancio

`expiresAt` en approvals no es cortesía: un borrador de email sobre la junta de
ayer **no debe poder enviarse hoy**. La acción retenida captura un contexto;
pasada su ventana de validez, la decisión correcta es expirar y que el agente
re-proponga con contexto fresco. La ventana la fija la política por clase de
acción (spec 002), no el envelope.

### 3.4 La denegación lleva feedback — `resolution.note`

`denied` con `note` del humano vuelve al agente. Es la diferencia entre un
gatekeeper mudo y uno educativo: el agente que sabe _por qué_ se negó ("no es
el tono que quiero con Ruba") adapta su próxima propuesta. El note es opcional
pero su canal de retorno es parte del contrato desde v1 — retrofit sería
imposible sin romper compatibilidad.

### 3.5 Dedup: los reintentos refuerzan, no duplican

Los agentes reintentan. Si el mismo agente propone la misma acción exacta dos
veces, el segundo intento **refuerza** el item pendiente (bump de actividad),
no crea un duplicado en la bandeja del humano. `dedupKey` = sha256 truncado de
agente+payload canónico. Clave distinta del fingerprint: el fingerprint protege
integridad, el dedupKey agrupa intención repetida.

### 3.6 `origin` siempre identifica al autor

Toda acción retenida responde "¿quién quiso hacer esto?": agente, servidor MCP
upstream, tool original, sesión si se conoce. La superficie lo muestra — la
confianza en la membrana depende de que el humano siempre pueda distinguir
"esto lo propuso OpenClaw" de "esto lo propuso muse".

## 4. Canonicalización (v1)

Subconjunto de RFC 8785 (JCS): claves ordenadas recursivamente, sin whitespace,
`undefined` omitido, números con formato `JSON.stringify`, no-finitos prohibidos.
No incluye normalización Unicode de strings — suficiente porque quien computa
y verifica el fingerprint es el mismo componente (el gateway). Si la
verificación se vuelve multi-implementación (futuros clientes Rust/móvil que
computen fingerprints), adoptar RFC 8785 completo será el cambio de `v: 2`.

## 5. Lo que el envelope NO es (límites explícitos)

- **No es el bus de plugins**. No transporta capacidades, descubrimiento ni
  configuración — eso es MCP entre gateway y upstreams. El envelope solo existe
  entre gateway y superficies, y entre gateway y su propia memoria de pendientes.
- **No clasifica riesgo**. La decisión de retener o dejar pasar es de la
  política del gateway (spec 002); el envelope registra `holdReason` como
  testimonio legible, no como mecanismo.
- **No es store**. El ciclo de vida vive en el gateway; el envelope es el
  formato de los mensajes, no la base de datos.
- **No lleva secretos**. Los payloads pueden contener contenido sensible
  (cuerpo de emails) — eso los mantiene dentro del boundary de confianza de
  Kyro. Las superficies externas (Signal) reciben proyecciones redacted, que
  son asunto del adaptador de superficie, no del envelope.

## 6. Compatibilidad hacia adelante

- Todo mensaje nuevo requiere bump de `v`.
- Campos opcionales nuevos pueden agregarse en v1 solo si su ausencia no cambia
  semántica (los parsers estrictos los admiten o los rechazan — decisión:
  campos desconocidos **se ignoran** en v1 para permitir extensión forward,
  pero el shape de los conocidos es exacto).
- El echo de fingerprint en `approve` es obligatorio desde ya — es más fácil
  relajar una exigencia que endurecerla después.
