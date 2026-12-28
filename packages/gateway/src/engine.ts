// Engine de intercepción — spec gateway/002 §4.
// Orquesta: clasificar → retener/pasar → surfacing → resolución → ejecución.
// Puro TS sin I/O propio: upstreams, canales, política, reloj e ids inyectados.

import {
  dedupKeyFor,
  fingerprintPayload,
  type ActionableItem,
  type ApprovalItem,
  type DecisionMessage,
  type NoticeItem,
  type Resolution,
  type SurfaceEvent,
  type ToolCallPayload,
} from '@kyro/protocol';
import { classify } from './classifier.js';
import { ItemStore } from './store.js';
import type {
  AuditEntry,
  AuditSink,
  DecisionSink,
  GatewayConfig,
  InterceptResult,
  ResolveOutcome,
  ToolAnnotations,
} from './types.js';
import { DEFAULT_TTL_MS, SEVERITY } from './types.js';

export class GatewayEngine {
  private readonly store = new ItemStore();
  private readonly now: () => number;
  private readonly idGen: () => string;
  private readonly audit: AuditSink;
  private readonly ttlMs: Record<'irreversible' | 'external', number>;

  /// F1 — trust grants en memoria: key 'agent|kind' → expiresAt.
  /// Decisión de seguridad deliberada: los grants NO sobreviven reinicio del
  /// daemon — la confianza se re-otorga explícitamente, jamás se hereda.
  private readonly grants = new Map<string, number>();
  /// F15 — emergency brake: side-effects (reversible+) se retienen todos.
  private brake = false;
  /// F10 — overlay de reglas creadas en caliente (desde la isla). Prevalece
  /// sobre el manifiesto estático: es la palabra MÁS reciente del usuario.
  private readonly manifestOverlay = new Map<
    string,
    'read' | 'reversible' | 'irreversible' | 'external'
  >();
  /// F13 — última actividad por agente, para presencia en superficies
  private readonly agentActivity = new Map<string, number>();
  /// F19 — contadores de la membrana misma
  private readonly counters = {
    intercepted: 0,
    passed: 0,
    held: 0,
    executed: 0,
    denied: 0,
    expired: 0,
    mismatches: 0,
    grantExecutions: 0,
    snoozed: 0,
  };

  constructor(private readonly config: GatewayConfig) {
    this.now = config.now ?? (() => Date.now());
    this.idGen = config.idGen ?? (() => crypto.randomUUID());
    this.ttlMs = { ...DEFAULT_TTL_MS, ...config.ttlMs };
    this.audit = config.audit ?? { record: () => {} };
    for (const item of config.initialItems ?? []) this.store.add(item);
  }

  // ---- arranque: conectar canales al sink y snapshot inicial ----

  readonly sink: DecisionSink = (decision, attestation) => {
    void this.resolve(decision, attestation);
  };

  async start(): Promise<void> {
    for (const channel of this.config.channels) {
      await channel.start(this.sink);
      await channel.publish(this.snapshot());
    }
  }

  async stop(): Promise<void> {
    for (const channel of this.config.channels) await channel.stop();
  }

  private snapshot(): SurfaceEvent {
    return { v: 1, type: 'snapshot', items: this.store.all() };
  }

  private async broadcast(item: ActionableItem): Promise<void> {
    const event: SurfaceEvent = { v: 1, type: 'upsert', item };
    for (const channel of this.config.channels) {
      try {
        await channel.publish(event);
      } catch {
        // un canal caído no detiene al resto — la bandeja es del bus (spec 003 §3)
      }
    }
  }

  private async broadcastRemove(id: string): Promise<void> {
    for (const channel of this.config.channels) {
      try {
        await channel.publish({ v: 1, type: 'remove', id });
      } catch {
        // un canal caído no detiene la evicción — mismo principio que broadcast
      }
    }
  }

  private record(entry: Omit<AuditEntry, 'at'>): void {
    this.audit.record({ at: this.now(), ...entry });
  }

  // ---- flujo principal: interceptación de una tool call ----

  async intercept(
    agent: string,
    namespacedTool: string,
    args: Record<string, unknown>,
    annotations?: ToolAnnotations,
  ): Promise<InterceptResult> {
    const sep = namespacedTool.indexOf('__');
    if (sep <= 0) return { status: 'unknown_tool', tool: namespacedTool };
    const server = namespacedTool.slice(0, sep);
    const tool = namespacedTool.slice(sep + 2);
    const upstream = this.config.upstreams.get(server);
    if (!upstream) return { status: 'unknown_tool', tool: namespacedTool };

    this.agentActivity.set(agent, this.now()); // F13 presencia
    this.counters.intercepted++;

    // F10 — manifiesto efectivo: overlay caliente sobre estático
    const effectiveManifest =
      this.manifestOverlay.size === 0
        ? this.config.manifest
        : { ...this.config.manifest, ...Object.fromEntries(this.manifestOverlay) };

    const { classification, policyError } = await classify(
      effectiveManifest,
      this.config.policy,
      { agent, server, tool, arguments: args },
      annotations,
    );

    // floor external — invariante de membrana: una tool que el servidor declara
    // openWorldHint NO puede pasar directo ni por manifiesto ni por overlay.
    // El manifiesto decide ENTRE holds (irreversible/external), jamás convierte
    // una acción-con-mundo en passthrough.
    if (
      annotations?.openWorldHint === true &&
      SEVERITY[classification.class] <= SEVERITY.reversible
    ) {
      classification.class = 'external';
      classification.reason =
        'el servidor declara efectos en el mundo (openWorldHint) — siempre requiere juicio humano';
    }
    this.record({
      event: policyError ? 'policy_error' : 'intercepted',
      agent,
      server,
      tool,
      decidedBy: classification.decidedBy,
    });

    // F15 — brake: todo side-effect se retiene mientras esté pisado el freno.
    // reads pasan siempre: son zero-risk y bloquearlos solo añade dolor.
    const brakeHolds = this.brake && SEVERITY[classification.class] > SEVERITY.read;

    // F1 — grant activo: ejecuta directo CON notice de transparencia.
    // Jamás external (floor del manifiesto — invariante de membrana).
    const grantKey = `${agent}|${server}.${tool}`;
    const grantExp = this.grants.get(grantKey);
    if (
      !brakeHolds &&
      grantExp !== undefined &&
      SEVERITY[classification.class] > SEVERITY.reversible &&
      classification.class !== 'external'
    ) {
      if (this.now() < grantExp) {
        try {
          const result = await upstream.callTool(tool, args);
          this.counters.grantExecutions++;
          this.record({ event: 'grant_executed', agent, server, tool, detail: grantKey });
          await this.emitPostExecutionNotice(agent, server, tool);
          return { status: 'executed', result };
        } catch (err) {
          return { status: 'upstream_error', message: errMessage(err) };
        }
      }
      this.grants.delete(grantKey); // expirado — lazy sweep
    }

    if (!brakeHolds && SEVERITY[classification.class] <= SEVERITY.reversible) {
      // pass-through — reads y reversibles no se retienen jamás
      try {
        const result = await upstream.callTool(tool, args);
        this.counters.passed++;
        this.record({ event: 'passed', agent, server, tool });
        if (classification.class === 'reversible') {
          await this.emitPostExecutionNotice(agent, server, tool);
        }
        return { status: 'executed', result };
      } catch (err) {
        return { status: 'upstream_error', message: errMessage(err) };
      }
    }

    // hold — irreversible/external: materializar ApprovalItem o reforzar dedup
    const payload: ToolCallPayload = { server, tool, arguments: args };
    const dedupKey = dedupKeyFor(agent, payload);
    const existing = this.store.findPendingByDedupKey(dedupKey);
    if (existing) {
      this.record({ event: 'reinforced', itemId: existing.id, agent, server, tool });
      const reinforced: InterceptResult = { status: 'pending_approval', itemId: existing.id };
      if (existing.expiresAt !== undefined) reinforced.expiresAt = existing.expiresAt;
      return reinforced;
    }

    const fingerprint = fingerprintPayload(payload);
    const ttl = this.ttlMs[classification.class as 'irreversible' | 'external'];
    const expiresAt = this.now() + ttl;
    const item: ApprovalItem = {
      v: 1,
      id: this.idGen(),
      mode: 'approval',
      kind: `${server}.${tool}`,
      title: `${server}.${tool}`,
      fields: fieldsFromPayload(args),
      origin: { agent, server, tool },
      createdAt: this.now(),
      expiresAt,
      dedupKey,
      payload,
      fingerprint,
      state: 'pending',
    };
    item.riskClass = classification.class;
    if (brakeHolds) {
      item.holdReason = '🚨 emergency brake — toda acción retenida hasta release';
    } else if (classification.reason !== undefined) item.holdReason = classification.reason;
    this.store.add(item);
    this.counters.held++;
    this.record({ event: 'held', itemId: item.id, agent, server, tool });
    await this.broadcast(item);
    return { status: 'pending_approval', itemId: item.id, expiresAt };
  }

  /// Transparencia de lo autónomo: las acciones reversibles pasan pero dejan
  /// notice — el humano siempre puede enterarse de lo que se hizo en su nombre.
  private async emitPostExecutionNotice(
    agent: string,
    server: string,
    tool: string,
  ): Promise<void> {
    const notice: NoticeItem = {
      v: 1,
      id: this.idGen(),
      mode: 'notice',
      kind: `${server}.${tool}`,
      title: `ejecutado: ${server}.${tool}`,
      origin: { agent, server, tool },
      createdAt: this.now(),
      state: 'active',
    };
    this.store.add(notice);
    await this.broadcast(notice);
  }

  // ---- resolución humana ----

  async resolve(
    decision: DecisionMessage,
    attestation: { channel: string; approver?: string },
  ): Promise<ResolveOutcome> {
    const item = this.store.get(decision.id);
    if (!item) return { status: 'unknown_item', id: decision.id };

    if (item.mode === 'notice') {
      if (decision.type !== 'ack' && decision.type !== 'dismiss') {
        return { status: 'invalid', reason: 'notice solo admite ack/dismiss' };
      }
      const to = decision.type === 'ack' ? 'acknowledged' : 'dismissed';
      const updated = this.store.transitionNotice(item.id, to, (n) => ({ ...n, state: to }));
      if (!updated) return { status: 'already_resolved', itemId: item.id, state: item.state };
      this.record({ event: to, itemId: item.id, channel: attestation.channel });
      await this.broadcast(updated);
      return { status: to, itemId: item.id };
    }

    // approval item
    if (item.state !== 'pending') {
      return { status: 'already_resolved', itemId: item.id, state: item.state };
    }

    // la expiración se verifica al decidir, no solo al mostrar (anti expiry-bypass)
    if (item.expiresAt !== undefined && this.now() > item.expiresAt) {
      const expired = this.store.transitionApproval(item.id, 'expired', (it) => ({
        ...it,
        state: 'expired',
        resolution: timeoutResolution(this.now()),
      }));
      if (expired) {
        this.record({ event: 'expired', itemId: item.id });
        await this.broadcast(expired);
      }
      return { status: 'expired', itemId: item.id };
    }

    if (decision.type === 'deny') {
      const resolution = humanResolution(decision, attestation, this.now());
      const denied = this.store.transitionApproval(item.id, 'denied', (it) => ({
        ...it,
        state: 'denied',
        resolution,
      }));
      if (!denied) return { status: 'already_resolved', itemId: item.id, state: item.state };
      this.counters.denied++;
      this.record({
        event: 'denied',
        itemId: item.id,
        channel: attestation.channel,
        approver: attestation.approver,
      });
      await this.broadcast(denied);
      return { status: 'denied', itemId: item.id };
    }

    // F3 — snooze: dormir el item, despierta solo vía sweep. No es resolución:
    // el item vuelve a pending — la decisión real queda pendiente para después.
    if (decision.type === 'snooze') {
      const wakeAt = this.now() + decision.durationMs;
      const snoozed = this.store.transitionApproval(item.id, 'snoozed', (it) => ({
        ...it,
        state: 'snoozed',
        wakeAt,
      }));
      if (!snoozed) return { status: 'already_resolved', itemId: item.id, state: item.state };
      this.counters.snoozed++;
      this.record({
        event: 'snoozed',
        itemId: item.id,
        channel: attestation.channel,
        detail: `wakeAt en ${Math.round(decision.durationMs / 60000)}min`,
      });
      await this.broadcast(snoozed);
      return { status: 'snoozed', itemId: item.id };
    }

    if (decision.type !== 'approve' && decision.type !== 'grant') {
      return { status: 'invalid', reason: 'approval solo admite approve/deny/grant/snooze' };
    }

    // F1 — grant jamás cubre external: el manifiesto es floor. Sin riskClass
    // (item legacy) también se rechaza — fail-closed.
    if (decision.type === 'grant') {
      if (item.riskClass === undefined || item.riskClass === 'external') {
        this.record({
          event: 'grant_denied_external',
          itemId: item.id,
          channel: attestation.channel,
          detail: item.riskClass ?? 'riskClass ausente',
        });
        return {
          status: 'invalid',
          reason: 'grant no aplica a external — el humano decide caso a caso',
        };
      }
    }

    // anti-TOCTOU: el echo debe coincidir con lo retenido — si no, la aprobación
    // es inválida pero el item sigue pending: el humano puede revisar de nuevo
    if (decision.fingerprint !== item.fingerprint) {
      this.counters.mismatches++;
      this.record({
        event: 'fingerprint_mismatch',
        itemId: item.id,
        channel: attestation.channel,
        approver: attestation.approver,
      });
      // F17 — diff view v1: re-broadcast de la verdad retenida. Toda superficie
      // re-renderiza el payload REAL — el humano ve qué es verdad vs lo que
      // clickeó. El diff rico campo-a-campo es iteración futura de UI; la
      // corrección de estado es la propiedad de seguridad y es ésta.
      await this.broadcast(item);
      return { status: 'fingerprint_mismatch', itemId: item.id };
    }

    // transición atómica a executing — exactly-once: solo UN approve puede pasar
    const executing = this.store.transitionApproval(item.id, 'approved', (it) => ({
      ...it,
      state: 'approved',
      resolution: humanResolution(decision, attestation, this.now()),
    }));
    if (!executing) return { status: 'already_resolved', itemId: item.id, state: item.state };
    await this.broadcast(executing);

    const upstream = this.config.upstreams.get(item.payload.server);
    if (!upstream) {
      const failed = this.failItem(item.id, 'upstream desaparecido');
      if (failed) await this.broadcast(failed);
      return { status: 'failed', itemId: item.id, message: 'upstream desaparecido' };
    }

    const started = this.store.transitionApproval(item.id, 'executing', (it) => ({
      ...it,
      state: 'executing',
    }));
    if (started) await this.broadcast(started);

    // F6 — args efectivos: lo editado por el humano o lo retenido original.
    // La continuidad ya se verificó por fingerprint arriba; lo que se ejecuta
    // es EXACTAMENTE lo que el humano firmó (editado o no).
    const editedArgs = decision.type === 'approve' ? decision.editedArguments : undefined;
    const effectiveArgs = editedArgs ?? item.payload.arguments;

    try {
      await upstream.callTool(item.payload.tool, effectiveArgs);
      const done = this.store.transitionApproval(item.id, 'executed', (it) => ({
        ...it,
        state: 'executed',
      }));
      if (done) {
        this.counters.executed++;
        if (editedArgs !== undefined) {
          // audit del edit: fingerprints de ambos + keys mutadas — jamás valores
          const mutatedKeys = Object.keys(editedArgs).filter(
            (k) => JSON.stringify(editedArgs[k]) !== JSON.stringify(item.payload.arguments[k]),
          );
          this.record({
            event: 'executed_edited',
            itemId: item.id,
            channel: attestation.channel,
            approver: attestation.approver,
            detail: `keys mutadas: ${mutatedKeys.join(',') || '(ninguna)'}; fp original ${item.fingerprint.slice(0, 12)}…`,
          });
        } else {
          this.record({
            event: 'executed',
            itemId: item.id,
            channel: attestation.channel,
            approver: attestation.approver,
          });
        }
        // F1 — registrar el grant tras ejecución exitosa
        if (decision.type === 'grant') {
          const key = `${item.origin.agent}|${item.kind}`;
          this.grants.set(key, this.now() + decision.durationMs);
          this.record({
            event: 'grant_registered',
            itemId: item.id,
            channel: attestation.channel,
            approver: attestation.approver,
            detail: `${key} por ${Math.round(decision.durationMs / 60000)}min`,
          });
        }
        await this.broadcast(done);
      }
      return { status: 'executed', itemId: item.id };
    } catch (err) {
      const failed = this.failItem(item.id, errMessage(err));
      if (failed) await this.broadcast(failed);
      return { status: 'failed', itemId: item.id, message: errMessage(err) };
    }
  }

  // ---- F15 emergency brake ----

  engageBrake(): void {
    if (!this.brake) {
      this.brake = true;
      this.record({ event: 'brake_engaged' });
    }
  }

  releaseBrake(): void {
    if (this.brake) {
      this.brake = false;
      this.record({ event: 'brake_released' });
    }
  }

  get brakeEngaged(): boolean {
    return this.brake;
  }

  /// F10 — registrar regla de manifiesto en caliente. El floor external NO se
  /// verifica aquí (no sabemos las anotaciones hasta el intercept) — se enforcea
  /// en la clasificación, siempre. Devuelve la regla creada para persistencia.
  addManifestRule(
    pattern: string,
    cls: 'read' | 'reversible' | 'irreversible' | 'external',
  ): { pattern: string; class: string } {
    this.manifestOverlay.set(pattern, cls);
    this.record({ event: 'intercepted', detail: `rule added: ${pattern} → ${cls}` });
    return { pattern, class: cls };
  }

  manifestRules(): Array<{ pattern: string; class: string }> {
    return [...this.manifestOverlay.entries()].map(([pattern, cls]) => ({ pattern, class: cls }));
  }

  /// F13 — presencia de agentes: última actividad vista por la membrana
  listAgents(): Array<{ agent: string; lastSeen: number }> {
    return [...this.agentActivity.entries()]
      .map(([agent, lastSeen]) => ({ agent, lastSeen }))
      .sort((a, b) => b.lastSeen - a.lastSeen);
  }

  /// F19 — métricas de la membrana misma
  metrics(): Record<string, number> {
    return { ...this.counters };
  }

  /// grants activos — para superficies y diagnóstico (sin secretos)
  listGrants(): Array<{ key: string; expiresAt: number }> {
    const now = this.now();
    return [...this.grants.entries()]
      .filter(([, exp]) => exp > now)
      .map(([key, expiresAt]) => ({ key, expiresAt }));
  }

  private failItem(id: string, _message: string): ApprovalItem | null {
    const failed = this.store.transitionApproval(id, 'failed', (it) => ({
      ...it,
      state: 'failed',
    }));
    if (failed) this.record({ event: 'failed', itemId: id });
    return failed;
  }

  // ---- sweep de expiración — el caller lo programa (interval/tick manual) ----

  async expireSweep(): Promise<number> {
    const expirables = this.store.expirableApprovals(this.now());
    for (const item of expirables) {
      const expired = this.store.transitionApproval(item.id, 'expired', (it) => ({
        ...it,
        state: 'expired',
        resolution: timeoutResolution(this.now()),
      }));
      if (expired) {
        this.counters.expired++;
        this.record({ event: 'expired', itemId: item.id });
        await this.broadcast(expired);
      }
    }

    // F3 — snoozed: el anti-rancio NO se congela dormido. Todo snoozed cuya
    // ventana expiró muere expired (aunque le falte para despertar); los que
    // están vivos y les llegó wakeAt despiertan a pending.
    for (const item of this.store.snoozedItems()) {
      if (item.expiresAt !== undefined && this.now() > item.expiresAt) {
        const expired = this.store.transitionApproval(item.id, 'expired', (it) => ({
          ...it,
          state: 'expired',
          resolution: timeoutResolution(this.now()),
        }));
        if (expired) {
          this.counters.expired++;
          this.record({ event: 'expired', itemId: item.id, detail: 'expiró dormido' });
          await this.broadcast(expired);
        }
        continue;
      }
      if (item.wakeAt === undefined || this.now() < item.wakeAt) continue; // aún duerme
      const woke = this.store.transitionApproval(item.id, 'pending', (it) => {
        const next = { ...it, state: 'pending' as const };
        delete next.wakeAt;
        return next;
      });
      if (woke) {
        this.record({ event: 'woke', itemId: item.id });
        await this.broadcast(woke);
      }
    }

    // P1 — evicción de terminales: la bandeja es memoria acotada. Conservamos
    // los últimos terminalCap; el resto sale con remove broadcasteado — las
    // superficies y la persistencia se enteran por el bus, como debe ser.
    const cap = this.config.terminalCap ?? 200;
    const terminals = this.store.terminalItemsOldestFirst();
    const toEvict = terminals.slice(0, Math.max(0, terminals.length - cap));
    for (const item of toEvict) {
      if (this.store.remove(item.id)) {
        this.record({ event: 'evicted', itemId: item.id, detail: `cap ${cap}` });
        await this.broadcastRemove(item.id);
      }
    }

    return expirables.length;
  }

  // ---- meta-tools del servidor kyro (spec 002 §2) ----
  // El agente solo ve lo que él mismo originó.

  checkStatus(agent: string, itemId: string): Record<string, unknown> {
    const item = this.store.get(itemId);
    if (!item || item.origin.agent !== agent) return { error: 'unknown_item' };
    const out: Record<string, unknown> = { state: item.state, kind: item.kind };
    if (item.mode === 'approval' && item.resolution?.note !== undefined) {
      out.note = item.resolution.note; // el feedback de denegación vuelve al agente
    }
    return out;
  }

  listPending(agent: string): Array<{ itemId: string; kind: string; expiresAt?: number }> {
    return this.store
      .all()
      .filter(
        (i): i is ApprovalItem =>
          i.mode === 'approval' && i.state === 'pending' && i.origin.agent === agent,
      )
      .map((i) => {
        const out: { itemId: string; kind: string; expiresAt?: number } = {
          itemId: i.id,
          kind: i.kind,
        };
        if (i.expiresAt !== undefined) out.expiresAt = i.expiresAt;
        return out;
      });
  }

  async cancel(agent: string, itemId: string): Promise<boolean> {
    const item = this.store.get(itemId);
    if (!item || item.mode !== 'approval' || item.origin.agent !== agent) return false;
    const cancelled = this.store.transitionApproval(itemId, 'cancelled', (it) => ({
      ...it,
      state: 'cancelled',
    }));
    if (!cancelled) return false;
    this.record({ event: 'cancelled', itemId, agent });
    await this.broadcast(cancelled);
    return true;
  }
}

// ---- helpers ----

/// Presentación payload-derived (invariante 5): los fields visibles se extraen
/// verbatim de los argumentos — escalares directos, objetos como JSON truncado.
/// El agente no escribe ni una palabra de lo que el humano ve.
function fieldsFromPayload(args: Record<string, unknown>): Array<{ label: string; value: string }> {
  const fields: Array<{ label: string; value: string; key?: string }> = [];
  for (const [key, value] of Object.entries(args)) {
    if (value === undefined) continue;
    let text: string;
    if (typeof value === 'string') text = value;
    else if (typeof value === 'number' || typeof value === 'boolean') text = String(value);
    else {
      const json = JSON.stringify(value);
      text = json.length > 120 ? json.slice(0, 117) + '…' : json;
    }
    if (text.length > 200) text = text.slice(0, 197) + '…';
    fields.push({ label: key, value: text, key });
  }
  return fields;
}

function humanResolution(
  decision: Extract<DecisionMessage, { type: 'approve' | 'deny' | 'grant' }>,
  attestation: { channel: string; approver?: string },
  now: number,
): Resolution {
  const r: Resolution = { decidedBy: 'human', channel: attestation.channel, decidedAt: now };
  if (attestation.approver !== undefined) r.approver = attestation.approver;
  if (decision.type === 'deny' && decision.note !== undefined) r.note = decision.note;
  return r;
}

function timeoutResolution(now: number): Resolution {
  return { decidedBy: 'timeout', decidedAt: now };
}

function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
