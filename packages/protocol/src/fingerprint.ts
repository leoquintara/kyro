// Fingerprint de payloads — spec protocol/001 §5.
// sha256 hex del canonical JSON del ToolCallPayload completo (server+tool+args).
// Solo corre en Node (gateway, CLI) — las superficies no computan fingerprints,
// solo los reenvían de vuelta en el approve (echo anti-TOCTOU).

import { createHash } from 'node:crypto';
import { canonicalJson } from './canonical.js';
import type { ToolCallPayload } from './envelope.js';

export function fingerprintPayload(payload: ToolCallPayload): string {
  return createHash('sha256').update(canonicalJson(payload), 'utf8').digest('hex');
}

/// La clave de dedup es independiente del fingerprint: dos llamadas idénticas
/// del mismo agente en la misma sesión refuerzan el mismo item pendiente.
/// Se computa sobre agente+payload para que reintentos exactos colapsen.
export function dedupKeyFor(agent: string, payload: ToolCallPayload): string {
  return createHash('sha256')
    .update(canonicalJson({ agent, payload }), 'utf8')
    .digest('hex')
    .slice(0, 32);
}
