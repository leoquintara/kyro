# Directivas de construcción con IA — Kyro

## Orden de trabajo

1. Leer `AGENTS.md` completo antes de tocar código.
2. **Spec-first**: el código implementa `specs/`, no al revés. Si la realidad
   exige diverger, implementa lo decidido y reporta la divergencia — jamás
   improvises ni edites la spec para cubrir el desvío. Una spec nunca se
   elimina: se versiona.
3. Un commit atómico por feature (Conventional Commits, inglés técnico).
4. Antes de commit: `yarn typecheck` + `yarn test` + `yarn lint` verdes,
   `yarn format` aplicado. Sin excepciones — el CI lo re-verifica.
5. Recall de Nous (`recall` sobre kyro/ membrana/ MCP) antes de diseñar:
   las decisiones previas del ecosistema mandan.

## Invariantes de membrana (no negociables — violación = revert)

Estas son las propiedades que hacen a Kyro una membrana y no un observador.
Un cambio que las debilita es un cambio incorrecto, aunque "funcione":

1. **Nada irreversible/external cruza sin aprobación humana con fingerprint
   verificado.** El approve sin echo de fingerprint es inválido, siempre.
2. **Fail-closed para irreversible/external; fail-open solo para
   read/reversible.** Si la clasificación falla, lo riesgoso se retiene.
3. **Exactly-once.** Un item aprobado ejecuta exactamente una vez. No existe
   resurrección de items: re-propuesta es item nuevo.
4. **No hay LLM en la ruta de intercepción ni de decisión.** El núcleo
   clasifica por reglas y consulta políticas como plugins. (La presentación
   puede usar derivación asistida en el futuro — ver invariante 5 — pero
   jamás decide retener ni ejecutar.)
5. **La presentación es payload-derived.** Lo que el humano ve y aprueba se
   deriva del payload retenido (destinatario, asunto, fecha — extraídos de
   `payload.arguments`), nunca de prosa que el agente escribió sobre su
   propia acción. El agente que describe su acción es el agente que puede
   mentir sobre ella. `title`/`fields` críticos se extraen del payload;
   el `body` libre del agente se renderiza como cita atribuida, jamás como
   hecho.
6. **El núcleo no hardcodea kinds ni integraciones.** Ni enum de servicios,
   ni un archivo por upstream. Todo MCP es upstream genérico.
7. **Validadores que nunca lanzan ni parsean a medias.** `v` desconocida o
   shape inexacto → null entero.

## Seguridad y privacidad

- Nunca loggear contenido de payloads (cuerpos de email, notas) — solo IDs,
  fingerprints y metadata. El payload vive dentro del boundary.
- Nada de secretos en código ni docs. El número de Signal del usuario y
  datos personales equivalentes viven en Nous/config local — jamás en este
  repo (puede volverse público).
- Las proyecciones hacia superficies externas (Signal) son redacted por
  construcción del adaptador: destinatario/asunto/resumen sí, cuerpo no.
- Todo cambio que toque intercepción, ejecución, fingerprint, proyección a
  superficies o la máquina de estados pasa por revisión del agente
  `kyro-sentinel` antes de merge.

## Estilo

- Español en comentarios, specs y docs — código e identificadores en inglés.
- TypeScript strict con `exactOptionalPropertyTypes` y
  `noUncheckedIndexedAccess` — no se relaja ninguna flag.
- Packages sin build step: TS source consumido directo.
- Tests vitest junto al código (`src/*.test.ts`); los bugs corregidos quedan
  pinned con test de regresión (skill `ai-regression-testing`).

## Flujo de desarrollo (workflow SDD del ecosistema)

Para features grandes: pipeline SDD global (specify → clarify → plan → tasks
→ implement → verify → sync) con los agentes `sdd-*`. Para cambios small:
implementación directa con TDD cuando aplique, verificación fresca antes de
marcar completado (`verification-before-completion`). Todo trabajo paralelo
en worktrees sigue `worktree-dispatch`/`worktree-report`/`worktree-reconcile`.

Al completar una feature verificada: notificar por Signal al usuario
(número en Nous, no en este repo) y registrar el hito con `remember`.
