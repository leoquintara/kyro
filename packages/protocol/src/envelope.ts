// Envelope de actionable items — spec protocol/001.
// Versionado: v:1 obligatorio en todo mensaje; mensajes con v desconocida
// se rechazan — nunca se parsean a medias.
//
// El envelope es el thin contract de Kyro: el núcleo define cómo se ve y
// se aprueba una cosa pendiente, jamás qué cosas existen. Los plugins
// (servidores MCP, agentes, superficies) definen kinds libremente.

// ---- provenance ----

/// Quién originó el item. Toda acción retenida tiene autor identificable:
/// la aprobación humana aplica a "este agente quiso hacer esto exacto".
export interface ItemOrigin {
  agent: string; // 'openclaw', 'devin', 'muse', 'claude-code'...
  server: string; // servidor MCP upstream — 'gmail', 'google-calendar'...
  tool: string; // tool original en el upstream — 'send_message'...
  session?: string; // identificador de sesión del agente si se conoce
}

// ---- payload ejecutable ----

/// La acción exacta que el gateway ejecutará tras aprobación.
/// La aprobación humana aplica a ESTE payload y solo a este — verificado
/// por fingerprint (anti-TOCTOU: el humano aprueba lo que vio, no otra cosa).
export interface ToolCallPayload {
  server: string;
  tool: string;
  arguments: Record<string, unknown>;
}

// ---- estados de ciclo de vida ----

/// ApprovalItem: pending → approved → executing → executed
///                    ↘ denied / expired / cancelled / failed (terminales)
/// 'cancelled': el agente retiró la acción antes de resolución.
/// 'failed': aprobado pero la ejecución upstream falló.
export type ApprovalState =
  | 'pending'
  | 'approved'
  | 'executing'
  | 'executed'
  | 'denied'
  | 'expired'
  | 'cancelled'
  | 'failed'
  | 'snoozed';

/// NoticeItem: active → acknowledged / dismissed / expired (terminales)
export type NoticeState = 'active' | 'acknowledged' | 'dismissed' | 'expired';

// ---- resolución ----

/// Audit trail de la decisión. El `note` en una denegación vuelve al agente:
/// el feedback de por qué se negó es cómo el agente aprende a no proponer
/// la misma acción otra vez.
export interface Resolution {
  decidedBy: 'human' | 'policy' | 'timeout';
  approver?: string; // identidad del aprobador (multi-usuario futuro)
  channel?: string; // superficie donde se decidió — 'island', 'signal', 'cli'...
  decidedAt: number; // epoch ms
  note?: string; // razón del humano al denegar — feedback para el agente
}

// ---- el envelope ----

interface ItemBase {
  v: 1;
  id: string; // uuid
  /// kind abierto con convención 'dominio.accion' — 'email.send',
  /// 'calendar.create', 'note.refine', 'reminder.fire', 'loop.aging'.
  /// El núcleo nunca hardcodea kinds: renderiza genérico vía fields.
  kind: string;
  title: string; // una línea — lo que se ve en la isla sin expandir
  body?: string; // markdown — detalle al expandir
  /// pares estructurados — Para:, Asunto:, Cuándo:. `key` es la clave del
  /// argumento origen cuando el field es payload-derived (la usa la edición F6).
  fields?: Array<{ label: string; value: string; key?: string }>;
  origin: ItemOrigin;
  createdAt: number; // epoch ms
  /// Después de expiresAt el item no es ejecutable ni visible.
  /// Protección contra contexto rancio: un borrador de email sobre la
  /// junta de ayer no debe poder enviarse hoy.
  expiresAt?: number;
  dedupKey?: string; // reintentos del agente refuerzan el mismo item, no duplican
}

/// Item que exige decisión humana antes de ejecutar.
/// El gradiente de autonomía lo decide la política del gateway (spec 002);
/// el envelope solo registra el resultado de esa clasificación.
export interface ApprovalItem extends ItemBase {
  mode: 'approval';
  payload: ToolCallPayload;
  fingerprint: string;
  /// clase de riesgo decidida al interceptar — aditivo v1. La usa el engine
  /// para verificar que un grant jamás cubre 'external' (floor del manifiesto).
  riskClass?: 'read' | 'reversible' | 'irreversible' | 'external';
  /// F3 — si está snoozed, cuándo despierta de vuelta a pending
  wakeAt?: number; // sha256 hex del canonical JSON del payload
  holdReason?: string; // por qué la política lo retuvo — legible para humanos
  state: ApprovalState;
  resolution?: Resolution;
}

/// Item de surfacing puro — no ejecuta nada: intenciones que disparan,
/// compromisos envejeciendo, notificación post-ejecución de acciones
/// reversibles que la política dejó pasar.
export interface NoticeItem extends ItemBase {
  mode: 'notice';
  state: NoticeState;
}

export type ActionableItem = ApprovalItem | NoticeItem;

// ---- mensajes de decisión (superficie → gateway) ----

/// La superficie responde approve con el fingerprint de lo que MOSTRÓ al
/// humano. El gateway lo compara contra el payload retenido: si difiere,
/// la aprobación es inválida (la acción cambió debajo de los ojos del usuario).
export type DecisionMessage =
  | {
      v: 1;
      type: 'approve';
      id: string;
      fingerprint: string;
      /// F6 edit-before-approve: reemplazo COMPLETO de arguments. El fingerprint
      /// es el del payload original mostrado (prueba de continuidad — el item
      /// editado es el item que se vio); lo que se ejecuta son EXACTAMENTE los
      /// editedArguments. No es loophole: lo editado es un payload nuevo que el
      /// humano firma explícitamente, y el diff queda en audit.
      editedArguments?: Record<string, unknown>;
    }
  | {
      v: 1;
      type: 'grant';
      id: string;
      fingerprint: string;
      /// F1 autonomía acotada: aprueba este item Y registra un trust grant
      /// para agent+kind por durationMs. Jamás aplica a clase external —
      /// el engine lo rechaza aunque la superficie lo pida (floor del manifiesto).
      durationMs: number;
    }
  | { v: 1; type: 'deny'; id: string; note?: string }
  | {
      v: 1;
      type: 'snooze';
      id: string;
      /// F3 — posponer: el item desaparece de la bandeja y vuelve a pending
      /// tras durationMs. Gestión de atención: no es ni sí ni no, es "ahora no".
      durationMs: number;
    }
  | { v: 1; type: 'ack'; id: string } // reconocer notice
  | { v: 1; type: 'dismiss'; id: string }; // descartar notice

// ---- eventos hacia las superficies (gateway → superficie) ----

/// Las superficies (isla, Signal, CLI) son renderers tontos de este stream.
/// 'snapshot' al conectar; después upserts incrementales.
export type SurfaceEvent =
  | { v: 1; type: 'upsert'; item: ActionableItem }
  | { v: 1; type: 'remove'; id: string }
  | { v: 1; type: 'snapshot'; items: ActionableItem[] };

// ---- validadores estrictos ----
// Todo mensaje que no cumple el shape exacto se rechaza.
// Nunca lanzar: devolver null y que el caller decida.

const APPROVAL_STATES: readonly string[] = [
  'pending',
  'approved',
  'executing',
  'executed',
  'denied',
  'expired',
  'cancelled',
  'failed',
  'snoozed',
];

const NOTICE_STATES: readonly string[] = ['active', 'acknowledged', 'dismissed', 'expired'];

function isObj(x: unknown): x is Record<string, unknown> {
  return typeof x === 'object' && x !== null;
}

function isStr(x: unknown): x is string {
  return typeof x === 'string' && x.length > 0;
}

function isNum(x: unknown): x is number {
  return typeof x === 'number' && Number.isFinite(x);
}

function optStr(x: unknown): x is string | undefined {
  return x === undefined || typeof x === 'string';
}

function optNum(x: unknown): x is number | undefined {
  return x === undefined || (typeof x === 'number' && Number.isFinite(x));
}

function parseOrigin(raw: unknown): ItemOrigin | null {
  if (!isObj(raw)) return null;
  if (!isStr(raw.agent) || !isStr(raw.server) || !isStr(raw.tool)) return null;
  if (!optStr(raw.session)) return null;
  const origin: ItemOrigin = { agent: raw.agent, server: raw.server, tool: raw.tool };
  if (raw.session !== undefined) origin.session = raw.session;
  return origin;
}

function parseFields(
  raw: unknown,
): Array<{ label: string; value: string; key?: string }> | null | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) return null;
  const out: Array<{ label: string; value: string; key?: string }> = [];
  for (const f of raw) {
    if (!isObj(f) || typeof f.label !== 'string' || typeof f.value !== 'string') return null;
    const field: { label: string; value: string; key?: string } = {
      label: f.label,
      value: f.value,
    };
    if (typeof f.key === 'string') field.key = f.key;
    out.push(field);
  }
  return out;
}

function parseBase(raw: Record<string, unknown>): Omit<ItemBase, 'v'> | null {
  if (!isStr(raw.id) || !isStr(raw.kind) || !isStr(raw.title)) return null;
  if (!optStr(raw.body) || !optStr(raw.dedupKey)) return null;
  if (!isNum(raw.createdAt) || !optNum(raw.expiresAt)) return null;
  const origin = parseOrigin(raw.origin);
  if (!origin) return null;
  const fields = parseFields(raw.fields);
  if (fields === null) return null;
  const base: Omit<ItemBase, 'v'> = {
    id: raw.id,
    kind: raw.kind,
    title: raw.title,
    origin,
    createdAt: raw.createdAt,
  };
  if (raw.body !== undefined) base.body = raw.body;
  if (fields !== undefined) base.fields = fields;
  if (raw.expiresAt !== undefined) base.expiresAt = raw.expiresAt;
  if (raw.dedupKey !== undefined) base.dedupKey = raw.dedupKey;
  return base;
}

function parseResolution(raw: unknown): Resolution | null | undefined {
  if (raw === undefined) return undefined;
  if (!isObj(raw)) return null;
  if (raw.decidedBy !== 'human' && raw.decidedBy !== 'policy' && raw.decidedBy !== 'timeout')
    return null;
  if (!isNum(raw.decidedAt)) return null;
  if (!optStr(raw.approver) || !optStr(raw.channel) || !optStr(raw.note)) return null;
  const r: Resolution = { decidedBy: raw.decidedBy, decidedAt: raw.decidedAt };
  if (raw.approver !== undefined) r.approver = raw.approver;
  if (raw.channel !== undefined) r.channel = raw.channel;
  if (raw.note !== undefined) r.note = raw.note;
  return r;
}

function isHexSha256(s: string): boolean {
  return /^[0-9a-f]{64}$/.test(s);
}

export function parseActionableItem(raw: unknown): ActionableItem | null {
  if (!isObj(raw)) return null;
  if (raw.v !== 1) return null;
  const base = parseBase(raw);
  if (!base) return null;

  if (raw.mode === 'approval') {
    if (!isObj(raw.payload)) return null;
    if (!isStr(raw.payload.server) || !isStr(raw.payload.tool) || !isObj(raw.payload.arguments))
      return null;
    if (!isStr(raw.fingerprint) || !isHexSha256(raw.fingerprint)) return null;
    if (!isStr(raw.state) || !APPROVAL_STATES.includes(raw.state)) return null;
    if (!optStr(raw.holdReason)) return null;
    const resolution = parseResolution(raw.resolution);
    if (resolution === null) return null;
    const item: ApprovalItem = {
      v: 1,
      ...base,
      mode: 'approval',
      payload: {
        server: raw.payload.server,
        tool: raw.payload.tool,
        arguments: raw.payload.arguments as Record<string, unknown>,
      },
      fingerprint: raw.fingerprint,
      state: raw.state as ApprovalState,
    };
    if (raw.holdReason !== undefined) item.holdReason = raw.holdReason;
    if (resolution !== undefined) item.resolution = resolution;
    if (
      typeof raw.riskClass === 'string' &&
      ['read', 'reversible', 'irreversible', 'external'].includes(raw.riskClass)
    ) {
      item.riskClass = raw.riskClass as 'read' | 'reversible' | 'irreversible' | 'external';
    }
    if (typeof raw.wakeAt === 'number' && Number.isFinite(raw.wakeAt)) item.wakeAt = raw.wakeAt;
    return item;
  }

  if (raw.mode === 'notice') {
    if (!isStr(raw.state) || !NOTICE_STATES.includes(raw.state)) return null;
    return { v: 1, ...base, mode: 'notice', state: raw.state as NoticeState };
  }

  return null;
}

export function parseDecisionMessage(raw: unknown): DecisionMessage | null {
  if (!isObj(raw)) return null;
  if (raw.v !== 1) return null;
  if (!isStr(raw.id)) return null;
  switch (raw.type) {
    case 'approve': {
      if (!isStr(raw.fingerprint) || !isHexSha256(raw.fingerprint)) return null;
      const m: DecisionMessage = {
        v: 1,
        type: 'approve',
        id: raw.id,
        fingerprint: raw.fingerprint,
      };
      if (raw.editedArguments !== undefined) {
        // objeto plano o nada — arrays/null/primitivas no son arguments válidos
        if (!isObj(raw.editedArguments) || Array.isArray(raw.editedArguments)) return null;
        (m as { editedArguments?: Record<string, unknown> }).editedArguments =
          raw.editedArguments as Record<string, unknown>;
      }
      return m;
    }
    case 'grant': {
      if (!isStr(raw.fingerprint) || !isHexSha256(raw.fingerprint)) return null;
      if (typeof raw.durationMs !== 'number' || !Number.isFinite(raw.durationMs)) return null;
      // acotado: mínimo 1 minuto, máximo 24h — la autonomía es siempre revisable
      if (raw.durationMs < 60_000 || raw.durationMs > 86_400_000) return null;
      return {
        v: 1,
        type: 'grant',
        id: raw.id,
        fingerprint: raw.fingerprint,
        durationMs: raw.durationMs,
      };
    }
    case 'deny': {
      if (!optStr(raw.note)) return null;
      const m: DecisionMessage = { v: 1, type: 'deny', id: raw.id };
      if (raw.note !== undefined) (m as { note?: string }).note = raw.note;
      return m;
    }
    case 'snooze': {
      if (typeof raw.durationMs !== 'number' || !Number.isFinite(raw.durationMs)) return null;
      // acotado: 1min a 7 días — posponer no es olvidar
      if (raw.durationMs < 60_000 || raw.durationMs > 604_800_000) return null;
      return { v: 1, type: 'snooze', id: raw.id, durationMs: raw.durationMs };
    }
    case 'ack':
      return { v: 1, type: 'ack', id: raw.id };
    case 'dismiss':
      return { v: 1, type: 'dismiss', id: raw.id };
    default:
      return null;
  }
}

export function parseSurfaceEvent(raw: unknown): SurfaceEvent | null {
  if (!isObj(raw)) return null;
  if (raw.v !== 1) return null;
  switch (raw.type) {
    case 'upsert': {
      const item = parseActionableItem(raw.item);
      if (!item) return null;
      return { v: 1, type: 'upsert', item };
    }
    case 'remove':
      if (!isStr(raw.id)) return null;
      return { v: 1, type: 'remove', id: raw.id };
    case 'snapshot': {
      if (!Array.isArray(raw.items)) return null;
      const items: ActionableItem[] = [];
      for (const i of raw.items) {
        const item = parseActionableItem(i);
        if (!item) return null;
        items.push(item);
      }
      return { v: 1, type: 'snapshot', items };
    }
    default:
      return null;
  }
}
