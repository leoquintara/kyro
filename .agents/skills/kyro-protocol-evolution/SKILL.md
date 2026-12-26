# kyro-protocol-evolution

Disciplina para evolucionar el envelope de actionable items (spec 001) sin
romper compatibilidad ni debilitar el contrato. Aplica al tocar
`packages/protocol` o `specs/protocol/`.

## La regla de oro

El envelope es un thin contract compartido por componentes que evolucionan
a ritmos distintos (gateway, isla, adaptadores de superficie, futuros
clientes móviles). Un cambio de contrato incorrecto no rompe un build —
rompe silenciosamente la confianza entre componentes en producción.

## Qué puede cambiar en v1 sin bump

- **Campos opcionales nuevos** cuya ausencia no cambia semántica. Test:
  un item sin el campo debe significar exactamente lo mismo que antes.
- **Kinds nuevos** — son strings abiertos por diseño, no requieren release.
- **Valores nuevos en `holdReason`, `channel`, `origin.agent`** — free-form
  por contrato.

## Qué exige bump de `v`

- Campos obligatorios nuevos en cualquier mensaje.
- Cambio de semántica de un campo existente (aunque el tipo no cambie).
- Estados nuevos en las máquinas de ciclo de vida — una superficie vieja
  que recibe un estado desconocido no sabe si el item es ejecutable.
- Cambios en canonicalización o fingerprinting (afecta verificación cruzada).
- Relajar una exigencia (p.ej. hacer opcional el echo de fingerprint) —
  técnicamente compatible hacia atrás, pero es un cambio de seguridad y se
  versiona para que el downgrade sea visible.

## Disciplina de parsers

- Campos **desconocidos** se ignoran (extensión forward).
- Shape de campos **conocidos** es exacto — un campo presente pero mal
  formado invalida el mensaje entero, nunca se tolera a medias.
- Validadores devuelven null, jamás lanzan. Única excepción documentada:
  `canonicalJson` lanza ante tipos no serializables/números no finitos —
  es error de programación del caller, no input de red.

## Checklist de cambio de contrato

1. Spec primero: editar `specs/protocol/00N-*.md` explicando el porqué.
2. Tipos → parsers → tests, en ese orden.
3. Golden vectors: todo cambio en canonicalización/fingerprint añade
   vectores de prueba con hashes esperados hardcodeados — son la única
   defensa contra drift silencioso entre implementaciones futuras (TS/Rust).
4. Items stored: si hay items persistidos en el formato viejo, decidir
   migración o dual-read — documentarlo en la spec.
5. Reportar en el commit si el cambio es forward-compatible, breaking,
   o requiere migración.
