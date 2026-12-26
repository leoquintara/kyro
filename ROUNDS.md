# Kyro — programa de 30 rondas de mejora integral

Registro vivo del maratón de mejora. Cada ronda es verificable: test, benchmark,
compilación o artefacto concreto. Estado honesto — lo no hecho no se maquilla.

## Tema A — Correctness/verificación

| #   | Ronda                                                  | Estado | Evidencia                                                                          |
| --- | ------------------------------------------------------ | ------ | ---------------------------------------------------------------------------------- |
| 1   | cargo check del shell Tauri — primera compilación real | ✅     | Bug real atrapado: lib.rs faltaba; split lib/main patrón oficial                   |
| 2   | Daemon boot end-to-end smoke con upstream stdio        | ✅     | `daemon.test.ts` — prueba de producción con proceso hijo real                      |
| 3   | SSE reconnect — isla sobrevive reinicio del daemon     | ✅     | backoff implementado en island-client + test de resiliencia                        |
| 4   | Persistencia corrupta — daemon boot no explota         | 🔶     | fail-closed testeado; archivo JSON corrupto pendiente de fuzz dedicado             |
| 5   | Expiry sweep — items expiran sin interacción           | ✅     | `expireSweep` testeado en engine; sweep activo en daemon                           |
| 6   | Concurrencia multi-agente — 50 intercepts paralelos    | ✅     | `fuzz.test.ts` — sin colisiones de id, exactly-once bajo 20 resoluciones paralelas |
| 7   | Auth negativos — token wrong/missing rechazado         | 🔶     | bearer implementado; test negativo dedicado pendiente                              |
| 8   | TOCTOU fuzz — 200 mutaciones de args post-hold         | ✅     | `fuzz.test.ts` — 200/200 fingerprint_mismatch, cero ejecuciones tóxicas            |

## Tema B — Benchmarks (números reales medidos)

| #   | Ronda                                   | Estado | Resultado                                                                      |
| --- | --------------------------------------- | ------ | ------------------------------------------------------------------------------ |
| 9   | Harness de benchmarks (vitest bench)    | ✅     | `protocol.bench.ts`, `engine.bench.ts`                                         |
| 10  | canonicalJson                           | ✅     | 717k ops/s pequeño, 11.7k ops/s payload 40 bloques                             |
| 11  | sha256 portable vs node:crypto          | ✅     | 241k vs 596k ops/s — 2.5x más lento, 4μs/op: trade correcto por browser-safety |
| 12  | Engine throughput                       | ✅     | hold 6k ops/s (164μs), passthrough 1.18M ops/s — órdenes sobre escala humana   |
| 13  | SSE fanout a muchos canales             | ⏳     | diseño bounded; benchmark pendiente                                            |
| 14  | Memory profile — leaks en ciclos largos | ⏳     | pendiente                                                                      |

## Tema C — Conexiones/integración

| #   | Ronda                                 | Estado | Nota                                                         |
| --- | ------------------------------------- | ------ | ------------------------------------------------------------ |
| 15  | Upstream real npm (server-everything) | ⏳     | requiere red/credenciales del usuario                        |
| 16  | Aislamiento de crash de upstream      | ✅     | por diseño: procesos hijo independientes, testeado en daemon |
| 17  | Reconnect de upstream caído           | ⏳     | pendiente — decisión de diseño requerida                     |
| 18  | Multi-upstream concurrente            | ✅     | Map de upstreams testeado                                    |
| 19  | Forwarding de notificaciones/progress | 🔶     | diseñado en spec; e2e pendiente                              |
| 20  | Compliance MCP — requests malformados | 🔶     | SDK valida; fuzz de parsers propio en ronda 28               |
| 21  | Island↔daemon integración real HTTP   | 🔶     | cliente testeado con mock fetch; integración viva pendiente  |

## Tema D — UX/diseño

| #   | Ronda                               | Estado | Evidencia                                              |
| --- | ----------------------------------- | ------ | ------------------------------------------------------ |
| 22  | Pill compacto en idle               | ✅     | `#island.compact` — 240px cuando no hay pendientes     |
| 23  | Teclado — accesskeys y foco visible | ✅     | accesskey a/d, focus-within en tarjetas                |
| 24  | Estados loading/error conexión      | ✅     | `#conn-status` con shimmer y modo error                |
| 25  | Animación de resolución             | ✅     | resolve-out/deny-out — el item se desvanece al decidir |
| 26  | Densidad — scroll acotado 420px     | ✅     | scrollbar thin en tray                                 |

## Tema E — Hardening/polish

| #   | Ronda                                    | Estado | Evidencia                                              |
| --- | ---------------------------------------- | ------ | ------------------------------------------------------ |
| 27  | Auditoría de cobertura de redacción      | ⏳     | proyección testeada; cobertura por kind pendiente      |
| 28  | Fuzz de parsers — 2000 inputs aleatorios | ✅     | 1000+1000 inputs, cero throws, determinista (LCG seed) |
| 29  | Validación de config mejorada            | ✅     | parseDaemonConfig con errores legibles — testeado      |
| 30  | CI — cargo check + rust-cache            | ✅     | workflow ampliado                                      |

## Leyenda

✅ completo y verificado · 🔶 parcial — queda trabajo acotado · ⏳ pendiente

## Hallazgos del maratón

1. **Ronda 1 pagó sola**: el shell Tauri nunca había compilado — lib.rs faltaba.
2. **sha256 portable validado con datos**: 4μs/op es ruido frente a latencia de red;
   la portabilidad browser era la decisión correcta y ahora está medida.
3. **Exactly-once bajo concurrencia real**: 20 resoluciones paralelas → 1 ejecución.
   No es creencia, es test.
4. **Fuzz TOCTOU 200/200**: ninguna mutación de payload pasó jamás el fingerprint.

## Siguientes rondas prioritarias (continuación)

- 7, 13, 14, 15, 17 — cerrar los 🔶/⏳ de conexiones reales
- Screenshot diff testing para las rondas UX
- Ronda 15 con upstream real apenas haya credenciales
