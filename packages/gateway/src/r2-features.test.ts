// ROUNDS2 — F6 edit-before-approve, F1 trust grants, F15 emergency brake.
// Cada feature es un contrato ejecutable, no una creencia.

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
}
class MemoryAudit {
  entries: AuditEntry[] = [];
  record(entry: AuditEntry): void {
    this.entries.push(entry);
  }
  has(event: AuditEntry['event']): boolean {
    return this.entries.some((e) => e.event === event);
  }
  find(event: AuditEntry['event']): AuditEntry | undefined {
    return this.entries.find((e) => e.event === event);
  }
}

let now: number;
let idCounter: number;
let gmail: MockUpstream;
let notion: MockUpstream;
let channel: MockChannel;
let audit: MemoryAudit;
let engine: GatewayEngine;

const SEND = { to: 'ruba@example.com', subject: 'Minuta EDI', body: 'texto original' };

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
    ttlMs: { external: 60_000, irreversible: 60_000 },
  });
});

async function heldItem(args: Record<string, unknown> = SEND): Promise<ApprovalItem> {
  await engine.intercept('openclaw', 'gmail__send_message', args, { openWorldHint: true });
  const items = channel.upsertedItems().filter((i): i is ApprovalItem => i.mode === 'approval');
  return items.at(-1)!;
}

// ---- F6 edit-before-approve ----

describe('F6 edit-before-approve', () => {
  it('edición ejecuta EXACTAMENTE los argumentos editados — no los retenidos', async () => {
    const item = await heldItem();
    const edited = { ...SEND, body: 'texto corregido por el humano' };
    const r = await engine.resolve(
      {
        v: 1,
        type: 'approve',
        id: item.id,
        fingerprint: item.fingerprint,
        editedArguments: edited,
      },
      { channel: 'island' },
    );
    expect(r.status).toBe('executed');
    expect(gmail.calls).toHaveLength(1);
    expect(gmail.calls[0]!.args.body).toBe('texto corregido por el humano');
    expect(gmail.calls[0]!.args.to).toBe(SEND.to); // lo no editado se conserva
  });

  it('audit registra executed_edited con keys mutadas — jamás valores', async () => {
    const item = await heldItem();
    const edited = { ...SEND, subject: 'asunto corregido' };
    await engine.resolve(
      {
        v: 1,
        type: 'approve',
        id: item.id,
        fingerprint: item.fingerprint,
        editedArguments: edited,
      },
      { channel: 'island' },
    );
    const entry = audit.find('executed_edited');
    expect(entry).toBeDefined();
    expect(entry!.detail).toContain('subject');
    expect(entry!.detail).not.toContain('asunto corregido'); // metadata, no contenido
    expect(audit.has('executed')).toBe(false); // no doble evento
  });

  it('sin edición ejecuta lo retenido — comportamiento original intacto', async () => {
    const item = await heldItem();
    await engine.resolve(
      { v: 1, type: 'approve', id: item.id, fingerprint: item.fingerprint },
      { channel: 'island' },
    );
    expect(gmail.calls[0]!.args.body).toBe('texto original');
    expect(audit.has('executed')).toBe(true);
    expect(audit.has('executed_edited')).toBe(false);
  });

  it('edición con fingerprint incorrecto NO ejecuta — la continuidad sigue mandando', async () => {
    const item = await heldItem();
    const r = await engine.resolve(
      {
        v: 1,
        type: 'approve',
        id: item.id,
        fingerprint: 'a'.repeat(64),
        editedArguments: { ...SEND, body: 'x' },
      },
      { channel: 'island' },
    );
    expect(r.status).toBe('fingerprint_mismatch');
    expect(gmail.calls).toHaveLength(0);
  });

  it('editedArguments vacío es válido — reemplazo completo explícito', async () => {
    const item = await heldItem();
    const r = await engine.resolve(
      { v: 1, type: 'approve', id: item.id, fingerprint: item.fingerprint, editedArguments: {} },
      { channel: 'island' },
    );
    expect(r.status).toBe('executed');
    expect(gmail.calls[0]!.args).toEqual({});
  });
});

// ---- F1 trust grants ----

describe('F1 trust grants acotados', () => {
  it('grant ejecuta el item y registra autonomía — siguiente call pasa directo', async () => {
    await engine.intercept(
      'openclaw',
      'notion__delete_page',
      { id: 'p1' },
      { destructiveHint: true },
    );
    const item = channel
      .upsertedItems()
      .filter((i): i is ApprovalItem => i.mode === 'approval')
      .at(-1)!;
    const r = await engine.resolve(
      { v: 1, type: 'grant', id: item.id, fingerprint: item.fingerprint, durationMs: 3_600_000 },
      { channel: 'island' },
    );
    expect(r.status).toBe('executed');
    expect(audit.has('grant_registered')).toBe(true);
    expect(engine.listGrants()).toHaveLength(1);
    expect(engine.listGrants()[0]!.key).toBe('openclaw|notion.delete_page');

    // mismo agent+kind — debe pasar SIN retenerse
    const r2 = await engine.intercept(
      'openclaw',
      'notion__delete_page',
      { id: 'p2' },
      {
        destructiveHint: true,
      },
    );
    expect(r2.status).toBe('executed');
    expect(audit.has('grant_executed')).toBe(true);
    // transparencia: el grant_executed deja notice — el humano se entera
    const notices = channel.upsertedItems().filter((i) => i.mode === 'notice');
    expect(notices.length).toBeGreaterThan(0);
  });

  it('grant expirado vuelve a retener — la autonomía caduca sola', async () => {
    await engine.intercept(
      'openclaw',
      'notion__delete_page',
      { id: 'p1' },
      { destructiveHint: true },
    );
    const item = channel
      .upsertedItems()
      .filter((i): i is ApprovalItem => i.mode === 'approval')
      .at(-1)!;
    await engine.resolve(
      { v: 1, type: 'grant', id: item.id, fingerprint: item.fingerprint, durationMs: 60_000 },
      { channel: 'island' },
    );
    now += 61_000; // expira el grant
    const r = await engine.intercept(
      'openclaw',
      'notion__delete_page',
      { id: 'p2' },
      {
        destructiveHint: true,
      },
    );
    expect(r.status).toBe('pending_approval'); // retenido de nuevo
    expect(engine.listGrants()).toHaveLength(0);
  });

  it('grant NO aplica a external — fail-closed aunque la superficie lo pida', async () => {
    const item = await heldItem(); // gmail.send_message es external (openWorldHint)
    const r = await engine.resolve(
      { v: 1, type: 'grant', id: item.id, fingerprint: item.fingerprint, durationMs: 3_600_000 },
      { channel: 'island' },
    );
    expect(r.status).toBe('invalid');
    expect(audit.has('grant_denied_external')).toBe(true);
    expect(gmail.calls).toHaveLength(0); // ni siquiera ejecutó el item
    expect(engine.listGrants()).toHaveLength(0);
  });

  it('grant de un agent+kind no contamina otro agent ni otro kind', async () => {
    await engine.intercept(
      'openclaw',
      'notion__delete_page',
      { id: 'p1' },
      { destructiveHint: true },
    );
    const item = channel
      .upsertedItems()
      .filter((i): i is ApprovalItem => i.mode === 'approval')
      .at(-1)!;
    await engine.resolve(
      { v: 1, type: 'grant', id: item.id, fingerprint: item.fingerprint, durationMs: 3_600_000 },
      { channel: 'island' },
    );
    const r1 = await engine.intercept(
      'devin',
      'notion__delete_page',
      { id: 'p2' },
      {
        destructiveHint: true,
      },
    );
    expect(r1.status).toBe('pending_approval'); // otro agente — retenido
    const r2 = await engine.intercept(
      'openclaw',
      'notion__update_page',
      { id: 'p3' },
      {
        destructiveHint: true,
      },
    );
    expect(r2.status).toBe('pending_approval'); // otro kind — retenido
  });
});

// ---- F15 emergency brake ----

describe('F15 emergency brake', () => {
  it('brake retiene hasta lo reversible — reads siguen pasando', async () => {
    engine.engageBrake();
    const r1 = await engine.intercept(
      'openclaw',
      'notion__create_page',
      { title: 'x' },
      {
        idempotentHint: true,
        destructiveHint: false,
      },
    );
    expect(r1.status).toBe('pending_approval'); // reversible retenido
    const r2 = await engine.intercept(
      'openclaw',
      'gmail__list_messages',
      {},
      { readOnlyHint: true },
    );
    expect(r2.status).toBe('executed'); // read sigue pasando
    expect(audit.has('brake_engaged')).toBe(true);
  });

  it('items retenidos por brake lo dicen en holdReason', async () => {
    engine.engageBrake();
    await engine.intercept(
      'openclaw',
      'notion__create_page',
      { title: 'x' },
      {
        idempotentHint: true,
        destructiveHint: false,
      },
    );
    const item = channel
      .upsertedItems()
      .filter((i): i is ApprovalItem => i.mode === 'approval')
      .at(-1)!;
    expect(item.holdReason).toContain('emergency brake');
  });

  it('brake congela grants activos — el pánico manda sobre la confianza', async () => {
    await engine.intercept(
      'openclaw',
      'notion__delete_page',
      { id: 'p1' },
      { destructiveHint: true },
    );
    const item = channel
      .upsertedItems()
      .filter((i): i is ApprovalItem => i.mode === 'approval')
      .at(-1)!;
    await engine.resolve(
      { v: 1, type: 'grant', id: item.id, fingerprint: item.fingerprint, durationMs: 3_600_000 },
      { channel: 'island' },
    );
    engine.engageBrake();
    const r = await engine.intercept(
      'openclaw',
      'notion__delete_page',
      { id: 'p2' },
      {
        destructiveHint: true,
      },
    );
    expect(r.status).toBe('pending_approval'); // grant congelado
  });

  it('release restaura el comportamiento normal', async () => {
    engine.engageBrake();
    engine.releaseBrake();
    const r = await engine.intercept(
      'openclaw',
      'notion__create_page',
      { title: 'x' },
      {
        idempotentHint: true,
        destructiveHint: false,
      },
    );
    expect(r.status).toBe('executed'); // reversible vuelve a pasar
    expect(audit.has('brake_released')).toBe(true);
  });
});

describe('F17 — mismatch re-broadcastea la verdad', () => {
  it('fingerprint incorrecto provoca upsert fresco del item real', async () => {
    const item = await heldItem();
    const before = channel.events.length;
    const r = await engine.resolve(
      { v: 1, type: 'approve', id: item.id, fingerprint: 'b'.repeat(64) },
      { channel: 'island' },
    );
    expect(r.status).toBe('fingerprint_mismatch');
    const fresh = channel.events.slice(before).filter((e) => e.type === 'upsert');
    expect(fresh.length).toBeGreaterThan(0); // la verdad vuelve a todas las superficies
    const upserted = (fresh.at(-1) as { item: { id: string; state: string } }).item;
    expect(upserted.id).toBe(item.id);
    expect(upserted.state).toBe('pending'); // sigue decidible — no se pierde
  });
});
