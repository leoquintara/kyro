// Tests del engine — siguiendo kyro-testing-contracts: propiedades de la
// máquina de estados y tests de amenaza del threat model como ejecutables.

import { describe, it, expect, beforeEach } from 'vitest';
import { GatewayEngine } from './engine';
import { baseClassification, classify } from './classifier';
import type { AuditEntry, Channel, PolicyEngine, UpstreamConnection } from './types';
import type { ActionableItem, ApprovalItem, SurfaceEvent } from '@kyro/protocol';
import { fingerprintPayload } from '@kyro/protocol';

// ---- fixtures ----

class MockUpstream implements UpstreamConnection {
  calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  failWith: Error | null = null;
  constructor(readonly id: string) {}
  async callTool(name: string, args: Record<string, unknown>): Promise<unknown> {
    if (this.failWith) throw this.failWith;
    this.calls.push({ name, args });
    return { ok: true };
  }
}

class MockChannel implements Channel {
  readonly securityClass = 'internal' as const;
  readonly capabilities = { decisions: true, notes: true, richText: false };
  events: SurfaceEvent[] = [];
  constructor(readonly id: string) {}
  async start(): Promise<void> {}
  async publish(event: SurfaceEvent): Promise<void> {
    this.events.push(event);
  }
  async stop(): Promise<void> {}
  upsertedItems(): ActionableItem[] {
    return this.events.flatMap((e) => (e.type === 'upsert' ? [e.item] : []));
  }
  lastStateOf(itemId: string): string | undefined {
    const upserts = this.upsertedItems().filter((i) => i.id === itemId);
    return upserts.at(-1)?.state;
  }
}

class MemoryAudit {
  entries: AuditEntry[] = [];
  record(entry: AuditEntry): void {
    this.entries.push(entry);
  }
  has(event: AuditEntry['event']): boolean {
    return this.entries.some((e) => e.event === event);
  }
}

let now: number;
let idCounter: number;
let upstreams: Map<string, UpstreamConnection>;
let gmail: MockUpstream;
let channel: MockChannel;
let audit: MemoryAudit;

function makeEngine(extra?: {
  manifest?: Record<string, 'read' | 'reversible' | 'irreversible' | 'external'>;
  policy?: PolicyEngine;
}): GatewayEngine {
  return new GatewayEngine({
    upstreams,
    channels: [channel],
    audit,
    now: () => now,
    idGen: () => `id-${idCounter++}`,
    ttlMs: { external: 1000, irreversible: 2000 },
    ...extra,
  });
}

const SEND = { to: 'ruba@example.com', subject: 'Minuta EDI', body: 'texto' };

beforeEach(() => {
  now = 1_000_000;
  idCounter = 0;
  gmail = new MockUpstream('gmail');
  upstreams = new Map([['gmail', gmail]]);
  channel = new MockChannel('cli');
  audit = new MemoryAudit();
});

// ---- clasificación en cascada ----

describe('clasificador en cascada', () => {
  it('manifiesto exacto gana sobre anotaciones', () => {
    const c = baseClassification({ 'gmail/send_message': 'read' }, 'gmail', 'send_message', {
      openWorldHint: true,
    });
    expect(c.class).toBe('read');
    expect(c.decidedBy).toBe('manifest');
  });

  it('wildcard de manifiesto aplica cuando no hay exacto', () => {
    const c = baseClassification({ 'gmail/*': 'external' }, 'gmail', 'whatever', undefined);
    expect(c.class).toBe('external');
  });

  it('openWorldHint → external, readOnlyHint → read, destructive → irreversible', () => {
    expect(baseClassification(undefined, 's', 't', { openWorldHint: true }).class).toBe('external');
    expect(baseClassification(undefined, 's', 't', { readOnlyHint: true }).class).toBe('read');
    expect(baseClassification(undefined, 's', 't', { destructiveHint: true }).class).toBe(
      'irreversible',
    );
  });

  it('sin anotaciones → default conservador irreversible', () => {
    const c = baseClassification(undefined, 's', 't', undefined);
    expect(c.class).toBe('irreversible');
    expect(c.decidedBy).toBe('default');
  });

  it('política escala severidad pero nunca degrada', async () => {
    const escalates: PolicyEngine = {
      evaluate: async () => ({ class: 'external', reason: 'destinatario externo' }),
    };
    const up = await classify(undefined, escalates, baseCall(), { destructiveHint: true });
    expect(up.classification.class).toBe('external');
    expect(up.classification.decidedBy).toBe('policy');

    const degrades: PolicyEngine = { evaluate: async () => ({ class: 'read' }) };
    const down = await classify(undefined, degrades, baseCall(), { destructiveHint: true });
    expect(down.classification.class).toBe('irreversible'); // degradación ignorada
  });

  it('política caída con base irreversible → fail-closed retiene', async () => {
    const broken: PolicyEngine = {
      evaluate: async () => {
        throw new Error('nous caído');
      },
    };
    const c = await classify(undefined, broken, baseCall(), { destructiveHint: true });
    expect(c.classification.decidedBy).toBe('failure');
    expect(c.policyError).toBe(true);
  });

  it('política caída con base read → fail-open pasa', async () => {
    const broken: PolicyEngine = {
      evaluate: async () => {
        throw new Error('caído');
      },
    };
    const c = await classify(undefined, broken, baseCall(), { readOnlyHint: true });
    expect(c.classification.class).toBe('read');
    expect(c.policyError).toBe(true);
  });
});

function baseCall() {
  return { agent: 'openclaw', server: 'gmail', tool: 'send_message', arguments: SEND };
}

// ---- flujo de retención ----

describe('intercepción y retención', () => {
  it('tool external → pending_approval con item publicado a canales', async () => {
    const engine = makeEngine();
    const r = await engine.intercept('openclaw', 'gmail__send_message', SEND, {
      openWorldHint: true,
    });
    expect(r.status).toBe('pending_approval');
    expect(channel.upsertedItems()).toHaveLength(1);
    expect(gmail.calls).toHaveLength(0); // jamás ejecuta antes de aprobación
  });

  it('tool read pasa transparente sin crear item', async () => {
    const engine = makeEngine();
    const r = await engine.intercept(
      'openclaw',
      'gmail__list_messages',
      {},
      {
        readOnlyHint: true,
      },
    );
    expect(r.status).toBe('executed');
    expect(gmail.calls).toHaveLength(1);
    expect(channel.upsertedItems()).toHaveLength(0);
  });

  it('reversible ejecuta y emite notice de transparencia', async () => {
    const engine = makeEngine();
    await engine.intercept('openclaw', 'gmail__create_draft', SEND, {
      idempotentHint: true,
      destructiveHint: false,
    });
    const notices = channel.upsertedItems().filter((i) => i.mode === 'notice');
    expect(notices).toHaveLength(1);
    expect(notices[0]?.title).toContain('ejecutado');
  });

  it('reintento idéntico del mismo agente refuerza el mismo item — no duplica', async () => {
    const engine = makeEngine();
    const r1 = await engine.intercept('openclaw', 'gmail__send_message', SEND, {
      openWorldHint: true,
    });
    const r2 = await engine.intercept('openclaw', 'gmail__send_message', SEND, {
      openWorldHint: true,
    });
    expect(r1.status).toBe('pending_approval');
    expect(r2.status).toBe('pending_approval');
    if (r1.status === 'pending_approval' && r2.status === 'pending_approval') {
      expect(r2.itemId).toBe(r1.itemId);
    }
    expect(channel.upsertedItems()).toHaveLength(1);
    expect(audit.has('reinforced')).toBe(true);
  });

  it('los fields visibles se derivan verbatim del payload — invariante 5', async () => {
    const engine = makeEngine();
    await engine.intercept('openclaw', 'gmail__send_message', SEND, { openWorldHint: true });
    const item = channel.upsertedItems()[0];
    const fields = Object.fromEntries((item?.fields ?? []).map((f) => [f.label, f.value]));
    expect(fields.to).toBe('ruba@example.com');
    expect(fields.subject).toBe('Minuta EDI');
    expect(fields.body).toBe('texto');
  });

  it('tool desconocida se rechaza sin efectos', async () => {
    const engine = makeEngine();
    expect((await engine.intercept('a', 'noserver__x', {})).status).toBe('unknown_tool');
    expect((await engine.intercept('a', 'sin_separador', {})).status).toBe('unknown_tool');
  });
});

// ---- resolución y amenazas ----

async function pendingItem(engine: GatewayEngine): Promise<ApprovalItem> {
  const r = await engine.intercept('openclaw', 'gmail__send_message', SEND, {
    openWorldHint: true,
  });
  if (r.status !== 'pending_approval') throw new Error('expected pending');
  const item = channel.upsertedItems().find((i) => i.id === r.itemId);
  if (!item || item.mode !== 'approval') throw new Error('no item');
  return item;
}

describe('resolución humana', () => {
  it('approve correcto ejecuta el payload retenido exacto — una sola vez', async () => {
    const engine = makeEngine();
    const item = await pendingItem(engine);
    const r = await engine.resolve(
      { v: 1, type: 'approve', id: item.id, fingerprint: item.fingerprint },
      { channel: 'cli', approver: 'spice' },
    );
    expect(r.status).toBe('executed');
    expect(gmail.calls).toHaveLength(1);
    expect(gmail.calls[0]).toEqual({ name: 'send_message', args: SEND });
    expect(channel.lastStateOf(item.id)).toBe('executed');
  });

  it('anti-TOCTOU: approve con fingerprint incorrecto es inválido y no ejecuta', async () => {
    const engine = makeEngine();
    const item = await pendingItem(engine);
    const wrong = 'f'.repeat(64);
    const r = await engine.resolve(
      { v: 1, type: 'approve', id: item.id, fingerprint: wrong },
      { channel: 'cli' },
    );
    expect(r.status).toBe('fingerprint_mismatch');
    expect(gmail.calls).toHaveLength(0);
    expect(audit.has('fingerprint_mismatch')).toBe(true);

    // el item sigue pending — el humano puede revisar y aprobar lo correcto
    const ok = await engine.resolve(
      { v: 1, type: 'approve', id: item.id, fingerprint: item.fingerprint },
      { channel: 'cli' },
    );
    expect(ok.status).toBe('executed');
  });

  it('exactly-once: doble approve — el segundo es already_resolved', async () => {
    const engine = makeEngine();
    const item = await pendingItem(engine);
    const approve = {
      v: 1 as const,
      type: 'approve' as const,
      id: item.id,
      fingerprint: item.fingerprint,
    };
    const first = await engine.resolve(approve, { channel: 'cli' });
    const second = await engine.resolve(approve, { channel: 'signal', approver: 'spice' });
    expect(first.status).toBe('executed');
    expect(second.status).toBe('already_resolved');
    expect(gmail.calls).toHaveLength(1); // UNA ejecución
  });

  it('carrera entre canales: solo un canal gana, el otro ve ya resuelto', async () => {
    const engine = makeEngine();
    const item = await pendingItem(engine);
    const approve = {
      v: 1 as const,
      type: 'approve' as const,
      id: item.id,
      fingerprint: item.fingerprint,
    };
    const [r1, r2] = await Promise.all([
      engine.resolve(approve, { channel: 'cli' }),
      engine.resolve(approve, { channel: 'signal' }),
    ]);
    const outcomes = [r1.status, r2.status].sort();
    expect(outcomes).toEqual(['already_resolved', 'executed']);
    expect(gmail.calls).toHaveLength(1);
  });

  it('deny con note: no ejecuta y el feedback queda disponible para el agente', async () => {
    const engine = makeEngine();
    const item = await pendingItem(engine);
    const r = await engine.resolve(
      { v: 1, type: 'deny', id: item.id, note: 'no es el tono' },
      { channel: 'cli', approver: 'spice' },
    );
    expect(r.status).toBe('denied');
    expect(gmail.calls).toHaveLength(0);
    const status = engine.checkStatus('openclaw', item.id);
    expect(status.state).toBe('denied');
    expect(status.note).toBe('no es el tono');
  });

  it('approve tras expiresAt → expired, jamás ejecuta — anti expiry-bypass', async () => {
    const engine = makeEngine();
    const item = await pendingItem(engine);
    now += 2000; // ttl external = 1000 en los fixtures
    const r = await engine.resolve(
      { v: 1, type: 'approve', id: item.id, fingerprint: item.fingerprint },
      { channel: 'cli' },
    );
    expect(r.status).toBe('expired');
    expect(gmail.calls).toHaveLength(0);
  });

  it('expireSweep expira pendientes vencidos y publica el cierre', async () => {
    const engine = makeEngine();
    const item = await pendingItem(engine);
    expect(await engine.expireSweep()).toBe(0);
    now += 2000;
    expect(await engine.expireSweep()).toBe(1);
    expect(channel.lastStateOf(item.id)).toBe('expired');
  });

  it('no-resurrección: item expirado no vuelve a pending ni ejecuta', async () => {
    const engine = makeEngine();
    const item = await pendingItem(engine);
    now += 2000;
    await engine.expireSweep();
    const r = await engine.resolve(
      { v: 1, type: 'approve', id: item.id, fingerprint: item.fingerprint },
      { channel: 'cli' },
    );
    expect(r.status).not.toBe('executed');
    expect(gmail.calls).toHaveLength(0);
  });

  it('fallo de upstream en ejecución → failed terminal, cero reintentos silenciosos', async () => {
    const engine = makeEngine();
    const item = await pendingItem(engine);
    gmail.failWith = new Error('smtp caído');
    const r = await engine.resolve(
      { v: 1, type: 'approve', id: item.id, fingerprint: item.fingerprint },
      { channel: 'cli' },
    );
    expect(r.status).toBe('failed');
    expect(channel.lastStateOf(item.id)).toBe('failed');
    gmail.failWith = null;
    // re-aprobar no hace nada — failed es terminal, no hay resurrección
    const again = await engine.resolve(
      { v: 1, type: 'approve', id: item.id, fingerprint: item.fingerprint },
      { channel: 'cli' },
    );
    expect(again.status).toBe('already_resolved');
    expect(gmail.calls).toHaveLength(0);
  });

  it('fingerprint estable ante reordenamiento — golden property anti-tautología', async () => {
    const engine = makeEngine();
    const item = await pendingItem(engine);
    // el fingerprint almacenado debe ser el del payload canónico real
    expect(item.fingerprint).toBe(
      fingerprintPayload({ server: 'gmail', tool: 'send_message', arguments: SEND }),
    );
    expect(item.fingerprint).toMatch(/^[0-9a-f]{64}$/);
  });
});

// ---- meta-tools y aislamiento entre agentes ----

describe('meta-tools del servidor kyro', () => {
  it('agente cancela su propio pendiente — cancelled terminal', async () => {
    const engine = makeEngine();
    const item = await pendingItem(engine);
    expect(await engine.cancel('openclaw', item.id)).toBe(true);
    expect(channel.lastStateOf(item.id)).toBe('cancelled');
    // y ya no puede aprobarse
    const r = await engine.resolve(
      { v: 1, type: 'approve', id: item.id, fingerprint: item.fingerprint },
      { channel: 'cli' },
    );
    expect(r.status).toBe('already_resolved');
    expect(gmail.calls).toHaveLength(0);
  });

  it('un agente NO puede cancelar items de otro — aislamiento', async () => {
    const engine = makeEngine();
    const item = await pendingItem(engine);
    expect(await engine.cancel('devin', item.id)).toBe(false);
    expect(engine.checkStatus('devin', item.id)).toEqual({ error: 'unknown_item' });
  });

  it('listPending solo devuelve los del propio agente', async () => {
    const engine = makeEngine();
    await pendingItem(engine);
    expect(engine.listPending('openclaw')).toHaveLength(1);
    expect(engine.listPending('devin')).toHaveLength(0);
  });
});
