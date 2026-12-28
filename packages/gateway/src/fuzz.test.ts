// fuzz + stress — rondas 6/8/28: concurrencia multi-agente, mutación TOCTOU,
// parsers que jamás crashean. Propiedades, no ejemplos.

import { describe, it, expect, beforeEach } from 'vitest';
import { GatewayEngine } from './engine';
import type { AuditEntry, Channel, UpstreamConnection } from './types';
import type { ActionableItem, ApprovalItem, SurfaceEvent } from '@kyro/protocol';
import { fingerprintPayload, parseActionableItem, parseDecisionMessage } from '@kyro/protocol';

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
}

let now: number;
let idCounter: number;
let gmail: MockUpstream;
let channel: MockChannel;
let audit: MemoryAudit;
let engine: GatewayEngine;

beforeEach(() => {
  now = 1_000_000;
  idCounter = 0;
  gmail = new MockUpstream('gmail');
  channel = new MockChannel('cli');
  audit = new MemoryAudit();
  engine = new GatewayEngine({
    upstreams: new Map([['gmail', gmail]]),
    channels: [channel],
    audit,
    now: () => now,
    idGen: () => `id-${idCounter++}`,
    ttlMs: { external: 60_000, irreversible: 60_000 },
  });
});

// ---- ronda 6: concurrencia multi-agente ----

describe('stress multi-agente concurrente', () => {
  it('50 intercepts paralelos de 5 agentes — cada uno su item, exactly-once global', async () => {
    const agents = ['openclaw', 'devin', 'muse', 'sentinel', 'atlas'];
    const results = await Promise.all(
      Array.from({ length: 50 }, (_, i) =>
        engine.intercept(
          agents[i % 5]!,
          'gmail__send_message',
          { to: `u${i}@x.com`, n: i },
          {
            openWorldHint: true,
          },
        ),
      ),
    );
    const pending = results.filter((r) => r.status === 'pending_approval');
    expect(pending.length).toBe(50); // args distintos → items distintos
    const ids = new Set(pending.map((r) => (r as { itemId: string }).itemId));
    expect(ids.size).toBe(50); // sin colisiones de id bajo concurrencia
  });

  it('resoluciones paralelas del mismo item — exactamente una ejecución', async () => {
    const r = await engine.intercept(
      'openclaw',
      'gmail__send_message',
      { to: 'a@b.c' },
      {
        openWorldHint: true,
      },
    );
    const item = channel
      .upsertedItems()
      .find(
        (i): i is ApprovalItem =>
          i.mode === 'approval' && i.id === (r as { itemId: string }).itemId,
      )!;
    const resolutions = await Promise.all(
      Array.from({ length: 20 }, (_, ch) =>
        engine.resolve(
          { v: 1, type: 'approve', id: item.id, fingerprint: item.fingerprint },
          { channel: `ch-${ch}` },
        ),
      ),
    );
    const executed = resolutions.filter((x) => x.status === 'executed');
    expect(executed).toHaveLength(1); // exactamente uno gana
    expect(gmail.calls).toHaveLength(1);
  });
});

// ---- ronda 8: fuzz TOCTOU ----

describe('fuzz TOCTOU — mutación de argumentos post-retención', () => {
  it('mutar cualquier campo del payload invalida el fingerprint — 200 mutaciones aleatorias', async () => {
    let mismatches = 0;
    for (let i = 0; i < 200; i++) {
      const args = { to: 'original@x.com', subject: 's', body: 'b', n: i };
      const r = await engine.intercept('openclaw', 'gmail__send_message', args, {
        openWorldHint: true,
      });
      const item = channel
        .upsertedItems()
        .find(
          (x): x is ApprovalItem =>
            x.mode === 'approval' && x.id === (r as { itemId: string }).itemId,
        )!;
      // simulación del ataque: el humano aprobó X pero el payload retenido es Y
      const mutated = { ...args };
      const keys = Object.keys(mutated);
      const key = keys[i % keys.length]!;
      (mutated as Record<string, unknown>)[key] = `MUTADO-${i}`;
      const evilFingerprint = fingerprintPayload({
        server: 'gmail',
        tool: 'send_message',
        arguments: mutated,
      });
      const res = await engine.resolve(
        { v: 1, type: 'approve', id: item.id, fingerprint: evilFingerprint },
        { channel: 'cli' },
      );
      if (res.status === 'fingerprint_mismatch') mismatches++;
    }
    expect(mismatches).toBe(200); // jamás se ejecuta lo que no se mostró
    expect(gmail.calls).toHaveLength(0); // ni una sola ejecución tóxica
  });
});

// ---- ronda 28: fuzz de parsers ----

describe('fuzz de parsers — basura aleatoria jamás crashea', () => {
  function randomGarbage(rng: () => number, depth: number): unknown {
    const pick = rng();
    if (depth > 3 || pick < 0.3) {
      const primitives = [
        null,
        undefined,
        0,
        -1,
        1e308,
        NaN,
        '',
        'v',
        '🏝️',
        true,
        false,
        123456789012345,
      ];
      return primitives[Math.floor(rng() * primitives.length)];
    }
    if (pick < 0.65) {
      const arr: unknown[] = [];
      for (let i = 0; i < rng() * 5; i++) arr.push(randomGarbage(rng, depth + 1));
      return arr;
    }
    const obj: Record<string, unknown> = {};
    const keys = ['v', 'id', 'mode', 'kind', 'state', 'payload', 'fingerprint', 'type', 'x'];
    for (let i = 0; i < rng() * 6; i++) {
      obj[keys[Math.floor(rng() * keys.length)]!] = randomGarbage(rng, depth + 1);
    }
    return obj;
  }
  // PRNG determinista — el fuzz debe ser reproducible
  function lcg(seed: number): () => number {
    let s = seed;
    return () => {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      return s / 0xffffffff;
    };
  }

  it('1000 inputs aleatorios — parseActionableItem devuelve null o item válido, nunca throw', () => {
    const rng = lcg(42);
    for (let i = 0; i < 1000; i++) {
      const garbage = randomGarbage(rng, 0);
      let result;
      expect(() => {
        result = parseActionableItem(garbage);
      }).not.toThrow();
      if (result !== null && result !== undefined) {
        // si aceptó, el item debe cumplir el contrato mínimo
        expect((result as { v: number }).v).toBe(1);
        expect(typeof (result as { id: string }).id).toBe('string');
      }
    }
  });

  it('1000 inputs aleatorios — parseDecisionMessage igual de robusto', () => {
    const rng = lcg(1337);
    for (let i = 0; i < 1000; i++) {
      expect(() => parseDecisionMessage(randomGarbage(rng, 0))).not.toThrow();
    }
  });
});
