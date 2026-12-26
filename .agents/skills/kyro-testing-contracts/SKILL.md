# kyro-testing-contracts

Cómo se testea una membrana. Aplica a todo test en Kyro, especialmente
`packages/protocol` y el futuro gateway. El estándar no es "tests verdes" —
es que los tests **demuestran** las propiedades de seguridad del contrato.

## Pirámide de propiedades

### 1. Golden vectors (la capa más valiosa)

Hashes y serializaciones esperadas **hardcodeadas** en el test — no
computadas con la misma función que implementa:

```ts
// MAL — tautología: si canonicalJson se rompe, el test se rompe con ella y pasa
expect(fingerprintPayload(p)).toBe(fingerprintPayload(p));

// BIEN — el vector fija el comportamiento contra una constante externa
expect(canonicalJson({ b: 1, a: 2 })).toBe('{"a":2,"b":1}');
expect(fingerprintPayload(VECTOR_PAYLOAD)).toBe('e3b0c44298fc…'); // sha256 real precomputado
```

Los golden vectors son la única defensa contra drift silencioso entre
implementaciones (hoy TS, mañana Rust/swift clientes). Todo cambio de
canonicalización añade vectores — ver `kyro-protocol-evolution`.

### 2. Propiedades, no ejemplos

Para parsers y canonicalización, pensar en invariantes universales:

- **Roundtrip**: `parse(serialize(x))` deep-equals `x` para todo x válido.
- **Nunca lanzar**: validadores con input arbitrario (fuzz de strings,
  números, nesting profundo, claves con unicode/emoji/`\0`) devuelven null
  o valor — jamás excepción. Un test que itera inputs hostiles vale más que
  diez ejemplos felices.
- **Invariancia de orden**: permutar claves de un objeto no cambia su
  canonicalización ni su fingerprint.
- **Sensibilidad**: cambiar un solo bit semántico (un caracter del body,
  el server, el tool) cambia el fingerprint — anti-TOCTOU demostrado.

### 3. Máquina de estados como contrato ejecutable

Los estados del ciclo de vida se testean como propiedades de transición:

- **Exactly-once**: desde cualquier secuencia de eventos válida, un item
  ejecuta una sola vez. Test: intentar aprobar dos veces, aprobar tras
  ejecutar, ejecutar tras expirar — todo debe ser no-op o error explícito.
- **Terminales inmutables**: `executed/denied/expired/cancelled/failed` no
  transicionan a nada. Todo intento se rechaza.
- **No-resurrección**: un item expirado jamás vuelve a pending.

### 4. Tests de amenaza (del threat model a ejecutables)

Cada fila de la tabla de `kyro-threat-model` merece un test que la demuestre
cerrada cuando exista la pieza: approve con fingerprint incorrecto rechazado,
aprobación tras expiresAt rechazada, origin auto-declarado ignorado, proyección
a superficie externa sin campos no-whitelisted.

## Convenciones

- vitest junto al código (`src/*.test.ts`), describe por unidad de contrato.
- Nombres de test en español que enuncian la propiedad: `'rechaza approve
con fingerprint que no coincide — anti-TOCTOU'`.
- Un bug corregido = un test de regresión que lo pincha antes del fix
  (skill global `ai-regression-testing`).
- Ningún test depende de red, reloj real ni orden de ejecución — inyectar
  `now` y las dependencias como parámetros.
