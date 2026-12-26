// Canonical JSON — spec protocol/001 §5.
// Serialización determinista para fingerprinting: mismas claves en distinto
// orden deben producir el mismo hash. Subconjunto de RFC 8785 (JCS):
// claves ordenadas recursivamente, sin whitespace, números con el formato
// de JSON.stringify. No es JCS completo (sin normalización Unicode NFKC
// en strings) — suficiente porque el fingerprint lo computa y verifica el
// mismo componente (el gateway); si un día se interopera con externos,
// adoptar RFC 8785 completo es un cambio de v:2.

export function canonicalJson(value: unknown): string {
  if (value === null) return 'null';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('canonicalJson: número no finito');
    return JSON.stringify(value);
  }
  if (typeof value === 'string') return JSON.stringify(value);
  if (Array.isArray(value)) {
    return '[' + value.map((v) => canonicalJson(v)).join(',') + ']';
  }
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj)
      .filter((k) => obj[k] !== undefined)
      .sort();
    const parts = keys.map((k) => JSON.stringify(k) + ':' + canonicalJson(obj[k]));
    return '{' + parts.join(',') + '}';
  }
  throw new Error(`canonicalJson: tipo no serializable — ${typeof value}`);
}
