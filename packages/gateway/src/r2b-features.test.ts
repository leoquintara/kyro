// Slice 1 R2B — F3 snooze, F10 rules+floor external, F13 presencia,
// F19 métricas, P1 evicción. Contratos ejecutables.

import { describe, it, expect, beforeEach } from 'vitest';
import { GatewayEngine } from './engine';
import type { AuditEntry, Channel, UpstreamConnection } from './types';
import type { ActionableItem, ApprovalItem, SurfaceEvent } from '@kyro/protocol';

class MockUpstream implements UpstreamConnection {
  calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  constructor(readonly id: string) {}
  async callTool(name: string, args: Record<string, unknown>): Promise<unknown> {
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
  removedIds(): string[] {
    return this.events.flatMap((e) => (e.type === 'remove' ? [e.id] : []));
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
let gmail: MockUpstream;
let notion: MockUpstream;
let channel: MockChannel;
let audit: MemoryAudit;
let engine: GatewayEngine;

beforeEach(() => {
  now = 1_000_000;
  idCounter = 0;
  gmail = new MockUpstream('gmail');
  notion = new MockUpstream('notion');
  channel = new MockChannel('cli');
  audit = new MemoryAudit();
  engine = new GatewayEngine({
    upstreams: new Map([
      ['gmail', gmail],
      ['notion', notion],
    ]),
    channels: [channel],
    audit,
    now: () => now,
    idGen: () => `id-${idCounter++}`,
    ttlMs: { external: 600_000, irreversible: 600_000 },
    terminalCap: 5,
  });
});

async function heldNotion(id: string): Promise<ApprovalItem> {
  await engine.intercept('openclaw', 'notion__delete_page', { id }, { destructiveHint: true });
  return channel
    .upsertedItems()
    .filter((i): i is ApprovalItem => i.mode === 'approval')
    .at(-1)!;
}

// ---- F3 snooze ----

describe('F3 snooze', () => {
  it('snooze duerme el item — despierta a pending vía sweep', async () => {
    const item = await heldNotion('p1');
    const r = await engine.resolve(
      { v: 1, type: 'snooze', id: item.id, durationMs: 300_000 },
      { channel: 'island' },
    );
    expect(r.status).toBe('snoozed');
    expect(audit.has('snoozed')).toBe(true);
    // dormido: no ejecutable
    now += 10_000;
    const rDenied = await engine.resolve(
      { v: 1, type: 'approve', id: item.id, fingerprint: item.fingerprint },
      { channel: 'island' },
    );
    expect(rDenied.status).toBe('already_resolved'); // snoozed no es pending
    // despierta
    now += 300_000;
    await engine.expireSweep();
    expect(audit.has('woke')).toBe(true);
    const woke = channel
      .upsertedItems()
      .filter((i): i is ApprovalItem => i.mode === 'approval' && i.id === item.id)
      .at(-1)!;
    expect(woke.state).toBe('pending');
    // y ahora sí se puede aprobar
    const ok = await engine.resolve(
      { v: 1, type: 'approve', id: item.id, fingerprint: item.fingerprint },
      { channel: 'island' },
    );
    expect(ok.status).toBe('executed');
  });

  it('item que expira dormido muere expired — posponer no congela el anti-rancio', async () => {
    const item = await heldNotion('p1');
    await engine.resolve(
      { v: 1, type: 'snooze', id: item.id, durationMs: 300_000 },
      { channel: 'x' },
    );
    now += 610_000; // ttl 600s expiró — aunque el wake de 300s también pasó, expirar manda
    await engine.expireSweep();
    const final = channel
      .upsertedItems()
      .filter((i): i is ApprovalItem => i.mode === 'approval' && i.id === item.id)
      .at(-1)!;
    expect(final.state).toBe('expired');
    expect(audit.has('woke')).toBe(false);
  });
});

// ---- F10 rules + floor external ----

describe('F10 rules desde la isla + floor external', () => {
  it('regla overlay de-escala lo anotado como destructivo — palabra del usuario', async () => {
    engine.addManifestRule('notion/delete_page', 'reversible');
    const r = await engine.intercept(
      'openclaw',
      'notion__delete_page',
      { id: 'p1' },
      {
        destructiveHint: true,
      },
    );
    expect(r.status).toBe('executed'); // pasó directo por regla explícita
    expect(engine.manifestRules()).toHaveLength(1);
  });

  it('floor external: ni el overlay puede hacer passthrough lo openWorldHint', async () => {
    engine.addManifestRule('gmail/send_message', 'read'); // el usuario lo intenta
    const r = await engine.intercept(
      'openclaw',
      'gmail__send_message',
      { to: 'x@y.z' },
      {
        openWorldHint: true,
      },
    );
    // el floor gana: se retiene igual — jamás passthrough con efectos en el mundo
    expect(r.status).toBe('pending_approval');
    const item = channel
      .upsertedItems()
      .filter((i): i is ApprovalItem => i.mode === 'approval')
      .at(-1)!;
    expect(item.riskClass).toBe('external');
    expect(item.holdReason).toContain('openWorldHint');
  });

  it('sin openWorldHint el overlay sí manda — el floor es específico, no paranoico', async () => {
    engine.addManifestRule('gmail/archive_thread', 'read');
    const r = await engine.intercept(
      'openclaw',
      'gmail__archive_thread',
      { id: 't1' },
      {
        destructiveHint: true, // destructivo pero NO external
      },
    );
    expect(r.status).toBe('executed');
  });

  it('overlay prevalece sobre manifiesto estático — la palabra más reciente', async () => {
    const engine2 = new GatewayEngine({
      upstreams: new Map([['notion', notion]]),
      channels: [channel],
      audit,
      now: () => now,
      idGen: () => `x-${idCounter++}`,
      ttlMs: { external: 60_000, irreversible: 60_000 },
      manifest: { 'notion/delete_page': 'irreversible' },
    });
    engine2.addManifestRule('notion/delete_page', 'reversible');
    const r = await engine2.intercept(
      'openclaw',
      'notion__delete_page',
      { id: 'p1' },
      {
        destructiveHint: true,
      },
    );
    expect(r.status).toBe('executed'); // overlay ganó al manifiesto estático
  });
});

// ---- F13 presencia ----

describe('F13 presencia de agentes', () => {
  it('listAgents refleja actividad ordenada por recencia', async () => {
    await engine.intercept('openclaw', 'gmail__list_messages', {}, { readOnlyHint: true });
    now += 5000;
    await engine.intercept('devin', 'gmail__list_messages', {}, { readOnlyHint: true });
    const agents = engine.listAgents();
    expect(agents).toHaveLength(2);
    expect(agents[0]!.agent).toBe('devin'); // más reciente primero
    expect(agents[1]!.agent).toBe('openclaw');
  });
});

// ---- F19 métricas ----

describe('F19 métricas de la membrana', () => {
  it('contadores reflejan el flujo completo', async () => {
    await engine.intercept('openclaw', 'gmail__list_messages', {}, { readOnlyHint: true });
    const item = await heldNotion('p1');
    await engine.resolve(
      { v: 1, type: 'approve', id: item.id, fingerprint: item.fingerprint },
      { channel: 'x' },
    );
    const m = engine.metrics();
    expect(m.intercepted).toBe(2);
    expect(m.passed).toBe(1);
    expect(m.held).toBe(1);
    expect(m.executed).toBe(1);
  });
});

// ---- P1 evicción de terminales ----

describe('P1 evicción — memoria acotada', () => {
  it('terminales por encima del cap salen con remove broadcasteado', async () => {
    // cap = 5 en este harness. Crear 7 items ejecutados.
    for (let i = 0; i < 7; i++) {
      await engine.intercept(
        'openclaw',
        'notion__delete_page',
        { id: `p${i}` },
        {
          destructiveHint: true,
        },
      );
      const item = channel
        .upsertedItems()
        .filter((x): x is ApprovalItem => x.mode === 'approval')
        .at(-1)!;
      await engine.resolve(
        { v: 1, type: 'approve', id: item.id, fingerprint: item.fingerprint },
        { channel: 'x' },
      );
    }
    await engine.expireSweep();
    expect(channel.removedIds().length).toBe(2); // 7 - cap 5
    expect(audit.has('evicted')).toBe(true);
    // los evictados son los más viejos
    const remaining = engine.metrics(); // sanity — engine sigue operativo
    expect(remaining.executed).toBe(7);
  });

  it('pending NUNCA se evicta — solo terminales', async () => {
    await heldNotion('alive');
    await engine.expireSweep();
    expect(channel.removedIds()).toHaveLength(0);
  });
});
