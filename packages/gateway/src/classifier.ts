// Clasificador en cascada — spec gateway/002 §3.
// Tres capas: manifiesto (floor explícito del usuario) → política dinámica
// (solo escala) → anotaciones MCP (baseline). Anotaciones ausentes → default
// conservador 'irreversible' (threat model: upstream puede mentir u omitir).

import type {
  Classification,
  PolicyEngine,
  RiskClass,
  ToolAnnotations,
  ToolClassManifest,
} from './types.js';
import { SEVERITY } from './types.js';

/// Deriva clase base desde anotaciones MCP. Mapping:
/// - openWorldHint → external (sale del boundary)
/// - readOnlyHint → read
/// - destructiveHint → irreversible
/// - idempotent && !destructive → reversible
/// - sin anotaciones útiles → null (cae al default conservador)
export function classFromAnnotations(annotations: ToolAnnotations | undefined): RiskClass | null {
  if (!annotations) return null;
  if (annotations.openWorldHint === true) return 'external';
  if (annotations.readOnlyHint === true) return 'read';
  if (annotations.destructiveHint === true) return 'irreversible';
  if (annotations.idempotentHint === true) return 'reversible';
  return null;
}

/// Capa 1 — manifiesto: 'server/tool' exacto primero, luego 'server/*'.
export function classFromManifest(
  manifest: ToolClassManifest | undefined,
  server: string,
  tool: string,
): RiskClass | null {
  if (!manifest) return null;
  const exact = manifest[`${server}/${tool}`];
  if (exact !== undefined) return exact;
  const wildcard = manifest[`${server}/*`];
  if (wildcard !== undefined) return wildcard;
  return null;
}

/// Clasificación base sin política: manifiesto ?? anotaciones ?? default.
export function baseClassification(
  manifest: ToolClassManifest | undefined,
  server: string,
  tool: string,
  annotations: ToolAnnotations | undefined,
): Classification {
  const fromManifest = classFromManifest(manifest, server, tool);
  if (fromManifest !== null) return { class: fromManifest, decidedBy: 'manifest' };
  const fromAnnotations = classFromAnnotations(annotations);
  if (fromAnnotations !== null) return { class: fromAnnotations, decidedBy: 'annotation' };
  // default conservador — una tool que no declara nada se retiene
  return { class: 'irreversible', decidedBy: 'default', reason: 'tool sin anotaciones MCP' };
}

/// Cascada completa con política dinámica. La política solo ESCALA severidad
/// sobre la base — jamás degrada (ni siquiera lo que el manifiesto dejó bajo:
/// el manifiesto es floor de confianza, no techo de riesgo).
///
/// Postura de fallo (spec 002 §6): si la política falla y la base es
/// irreversible/external → fail-closed, retiene con decidedBy 'failure'.
/// Si la base es read/reversible → fail-open, pasa con la base.
export async function classify(
  manifest: ToolClassManifest | undefined,
  policy: PolicyEngine | undefined,
  call: {
    agent: string;
    server: string;
    tool: string;
    arguments: Record<string, unknown>;
  },
  annotations: ToolAnnotations | undefined,
): Promise<{ classification: Classification; policyError: boolean }> {
  const base = baseClassification(manifest, call.server, call.tool, annotations);
  if (!policy) return { classification: base, policyError: false };

  try {
    const verdict = await policy.evaluate({ ...call, base: base.class });
    if (SEVERITY[verdict.class] > SEVERITY[base.class]) {
      const escalated: Classification = { class: verdict.class, decidedBy: 'policy' };
      if (verdict.reason !== undefined) escalated.reason = verdict.reason;
      return { classification: escalated, policyError: false };
    }
    return { classification: base, policyError: false };
  } catch {
    if (SEVERITY[base.class] >= SEVERITY.irreversible) {
      return {
        classification: {
          class: base.class,
          decidedBy: 'failure',
          reason: 'política dinámica no disponible — fail-closed',
        },
        policyError: true,
      };
    }
    return { classification: base, policyError: true };
  }
}
