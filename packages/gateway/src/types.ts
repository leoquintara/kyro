// Tipos base del gateway — spec gateway/002 + channels/003.
// Puertos driven: el núcleo define interfaces, las implementaciones son plugins.

import type { DecisionMessage, SurfaceEvent } from '@kyro/protocol';

// ---- riesgo y clasificación ----

export type RiskClass = 'read' | 'reversible' | 'irreversible' | 'external';

/// Orden de severidad — la política dinámica solo puede escalar.
export const SEVERITY: Record<RiskClass, number> = {
  read: 0,
  reversible: 1,
  irreversible: 2,
  external: 3,
};

export interface ToolAnnotations {
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
}

export interface ToolDescriptor {
  server: string;
  name: string;
  annotations?: ToolAnnotations;
}

export interface Classification {
  class: RiskClass;
  decidedBy: 'manifest' | 'policy' | 'annotation' | 'default' | 'failure';
  reason?: string;
}

// ---- puerto: upstream ----

/// Un upstream MCP visto desde el núcleo. La implementación real habla MCP
/// stdio/http; los tests usan mocks. El núcleo no sabe la diferencia.
export interface UpstreamConnection {
  readonly id: string;
  callTool(name: string, args: Record<string, unknown>): Promise<unknown>;
}

// ---- puerto: política dinámica ----

/// Plugin de política (p.ej. censores de Nous). Evalúa contexto y propone
/// una clase — el engine solo la acepta si ESCALA severidad sobre la base.
/// `hold` con reason legible es cómo la política explica retenciones.
export interface PolicyEngine {
  evaluate(call: {
    agent: string;
    server: string;
    tool: string;
    arguments: Record<string, unknown>;
    base: RiskClass;
  }): Promise<{ class: RiskClass; reason?: string }>;
}

// ---- puerto: canal (spec 003) ----

export interface ChannelCapabilities {
  decisions: boolean;
  notes: boolean;
  richText: boolean;
}

/// Punto de entrada de decisiones — el canal atestigua identidad del aprobador
/// por su propio mecanismo antes de llamar al sink.
export type DecisionSink = (
  decision: DecisionMessage,
  attestation: { channel: string; approver?: string },
) => void;

export interface Channel {
  readonly id: string;
  readonly securityClass: 'internal' | 'external';
  readonly capabilities: ChannelCapabilities;
  start(sink: DecisionSink): Promise<void>;
  publish(event: SurfaceEvent): Promise<void>;
  stop(): Promise<void>;
}

// ---- taxonomía de resultados hacia el agente (skill kyro-mcp-gateway) ----

export type InterceptResult =
  | { status: 'executed'; result: unknown }
  | { status: 'pending_approval'; itemId: string; expiresAt?: number }
  | { status: 'policy_denied'; reason: string }
  | { status: 'upstream_unavailable'; server: string }
  | { status: 'upstream_error'; message: string }
  | { status: 'unknown_tool'; tool: string };

export type ResolveOutcome =
  | { status: 'executed'; itemId: string }
  | { status: 'denied'; itemId: string }
  | { status: 'failed'; itemId: string; message: string }
  | { status: 'acknowledged'; itemId: string }
  | { status: 'dismissed'; itemId: string }
  | { status: 'snoozed'; itemId: string }
  | { status: 'already_resolved'; itemId: string; state: string }
  | { status: 'expired'; itemId: string }
  | { status: 'fingerprint_mismatch'; itemId: string }
  | { status: 'unknown_item'; id: string }
  | { status: 'invalid'; reason: string };

// ---- auditoría append-only — metadata y fingerprints, jamás contenido ----

export interface AuditEntry {
  at: number;
  event:
    | 'intercepted'
    | 'passed'
    | 'held'
    | 'reinforced'
    | 'executed'
    | 'failed'
    | 'denied'
    | 'expired'
    | 'cancelled'
    | 'acknowledged'
    | 'dismissed'
    | 'fingerprint_mismatch'
    | 'policy_error'
    | 'executed_edited'
    | 'grant_executed'
    | 'grant_registered'
    | 'grant_denied_external'
    | 'brake_engaged'
    | 'brake_released'
    | 'snoozed'
    | 'woke'
    | 'evicted';
  /// metadata adicional — jamás contenido de payload. En executed_edited:
  /// fingerprints de original y editado + keys mutadas.
  detail?: string | undefined;
  itemId?: string | undefined;
  agent?: string | undefined;
  server?: string | undefined;
  tool?: string | undefined;
  channel?: string | undefined;
  approver?: string | undefined;
  decidedBy?: string | undefined;
}

export interface AuditSink {
  record(entry: AuditEntry): void;
}

// ---- configuración ----

/// Manifiesto: 'server/tool' o 'server/*' → clase. Capa 1 — palabra
/// explícita del usuario, siempre gana como floor de clasificación.
export type ToolClassManifest = Record<string, RiskClass>;

export interface GatewayConfig {
  upstreams: ReadonlyMap<string, UpstreamConnection>;
  channels: Channel[];
  manifest?: ToolClassManifest;
  policy?: PolicyEngine;
  /// TTL de pendientes por clase — protección anti contexto rancio.
  ttlMs?: Partial<Record<'irreversible' | 'external', number>>;
  /// Items pre-cargados (hidratación desde persistencia al boot del daemon).
  initialItems?: import('@kyro/protocol').ActionableItem[];
  /// Reloj inyectable — los tests controlan el tiempo.
  now?: () => number;
  idGen?: () => string;
  audit?: AuditSink;  /// P1 — máximo de items terminales retenidos en memoria antes de evicción
  /// en sweep. Default 200 si ausente.
  terminalCap?: number;
}

export const DEFAULT_TTL_MS: Record<'irreversible' | 'external', number> = {
  irreversible: 4 * 60 * 60 * 1000, // 4h
  external: 60 * 60 * 1000, // 1h — lo externo caduca rápido
};
