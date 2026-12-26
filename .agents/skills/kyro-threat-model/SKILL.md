# kyro-threat-model

Modelo de amenazas de la membrana. Aplícalo al diseñar cualquier pieza del
flujo intercept → hold → decide → execute, y al revisar con `kyro-sentinel`.
Un diseño que no pasó por este modelo es un diseño incompleto.

## Activos (lo que protegemos, en orden)

1. **Integridad de la aprobación** — que "el humano aprobó X" signifique X
   exacto y nada más. El activo central; todo lo demás le sirve.
2. **Atención del humano** — la membrana depende de decisiones reales, no de
   rubber-stamping. Un sistema que entrena al humano a clickear sin leer ha
   perdido el activo aunque cada clic sea "voluntario".
3. **Confidencialidad del payload** — cuerpos de email, notas, datos que el
   agente legitimately necesita pero que no deben fugarse a superficies
   externas ni logs.
4. **Disponibilidad del trabajo del agente** — lo último deliberadamente:
   mejor un agente atascado que una aprobación corrupta. Pero un sistema
   que atasca todo será desinstalado — la disponibilidad es activo de
   adopción, no de seguridad.

## Actores de amenaza

- **Agente comprometido o malicioso** — prompt injection upstream convierte
  al agente en atacante con credenciales legítimas. Es el actor principal:
  Kyro existe precisamente porque los agentes no son confiables.
- **Upstream MCP malicioso** — un servidor que miente en sus anotaciones
  (`readOnlyHint: true` en una tool destructiva) o envenena resultados.
- **Superficie comprometida** — un renderer que aprueba sin mostrar, o
  muestra distinto de lo que aprobará.
- **Contenido inyectado** — texto hostil dentro de `title`/`body`/`fields`
  o dentro de resultados de tools, dirigido al humano o a otros agentes.

## Superficies de ataque y mitigaciones de contrato

| ataque                                         | mecanismo                  | mitigación                                                                                                                 |
| ---------------------------------------------- | -------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Payload muta tras mostrar                      | TOCTOU                     | echo de fingerprint obligatorio; ejecución del payload retenido, jamás re-lectura                                          |
| Agente describe su acción favorablemente       | decepción de presentación  | presentación payload-derived (invariante 5); prosa del agente renderizada como cita atribuida                              |
| Diluvio de items para entrenar clic automático | approval fatigue           | dedup por dedupKey; rate-limit por agente/kind; la isla agrupa y jamás autentica volumen como normalidad                   |
| Un clic aprueba más de lo mostrado             | confused deputy / batching | una aprobación = un item = una ejecución; no existe "aprobar todo" en el contrato                                          |
| Item re-ejecuta tras aprobación                | replay                     | exactly-once con transición atómica; estados terminales inmutables                                                         |
| Acción ejecuta tras su ventana de validez      | expiry bypass              | expiresAt verificado en el gateway al ejecutar, no solo al mostrar; el reloj es del gateway                                |
| Agente suplanta a otro                         | origin spoofing            | origin lo fija el gateway desde la conexión autenticada del agente, nunca de campos auto-declarados                        |
| Fuga a Signal/superficies externas             | redaction failure          | proyecciones whitelisted por kind — lo no declarado seguro no sale; cuerpo nunca sale                                      |
| Contenido hostil en markdown renderizado       | injection visual           | `body` se renderiza sanitizado — sin HTML crudo, sin imágenes remotas, links como texto plano o con confirmación           |
| Anotaciones MCP mentirosas                     | upstream hostile           | capa 3 es solo baseline: el manifiesto del usuario (capa 1) corrige; anotaciones ausentes → clase conservadora por defecto |
| DoS al upstream tras aprobación                | reintentos                 | cero reintentos automáticos de acciones external; failed es terminal y visible                                             |

## Preguntas obligatorias del diseño nuevo

1. ¿Qué pasa si el agente miente en cada campo que controla?
2. ¿Qué pasa si este componente cae a mitad de la operación? ¿en qué estado
   queda el item y es seguro?
3. ¿Esta pieza puede usarse para ejecutar sin que el humano haya visto el
   payload exacto?
4. ¿Esta comodidad nueva es un fail-open disfrazado?
5. ¿El humano puede distinguir volumen anómalo de pendientes? (fatiga)

## Lo que NO está en scope del modelo

El host comprometido (el malware local ya ganó), el humano coaccionado, y la
seguridad de la cuenta de upstreams (OAuth de Gmail etc. — se delega al
secret store del host, nunca en payloads ni logs de Kyro).
