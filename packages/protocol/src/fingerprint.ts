// Fingerprint de payloads — spec protocol/001 §5.
// sha256 hex del canonical JSON del ToolCallPayload completo (server+tool+args).
// Portable Node/browser — el barrel de protocol debe ser browser-safe
// porque el island webview valida envelopes. Las superficies no computan
// fingerprints por decisión de diseño, pero el módulo no puede romperles el bundle.

import { sha256Hex } from './sha256.js';
import { canonicalJson } from './canonical.js';
import type { ToolCallPayload } from './envelope.js';

export function fingerprintPayload(payload: ToolCallPayload): string {
  return sha256Hex(canonicalJson(payload));
}

/// La clave de dedup es independiente del fingerprint: dos llamadas idénticas
/// del mismo agente en la misma sesión refuerzan el mismo item pendiente.
/// Se computa sobre agente+payload para que reintentos exactos colapsen.
export function dedupKeyFor(agent: string, payload: ToolCallPayload): string {
  return sha256Hex(canonicalJson({ agent, payload })).slice(0, 32);
}
