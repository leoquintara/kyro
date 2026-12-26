// Integración canal CLI — spec 003 en ejecución:
// item retenido → proyección impresa → comando del operador → sink → engine
// → ejecución exactly-once en upstream. El canal nunca ve lógica de membrana,
// solo renderiza y atestigua.

import { describe, it, expect, beforeEach } from 'vitest';
import { CliChannel } from './index';
import { GatewayEngine, type UpstreamConnection } from '@kyro/gateway';

class MockUpstream implements UpstreamConnection {
  calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  constructor(readonly id: string) {}
  async callTool(name: string, args: Record<string, unknown>): Promise<unknown> {
    this.calls.push({ name, args });
    return { ok: true };
  }
}

/// input controlado por el test — push de líneas como si el operador tecleara
function makeIO() {
  const output: string[] = [];
  const queue: string[] = [];
  const waiters: Array<() => void> = [];
  return {
    output,
    pushLine(line: string) {
      queue.push(line);
      waiters.splice(0).forEach((w) => w());
    },
    io: {
      write: (text: string) => output.push(text),
      lines: {
        [Symbol.asyncIterator]: () => ({
          next(): Promise<IteratorResult<string>> {
            if (queue.length > 0) return Promise.resolve({ value: queue.shift()!, done: false });
            return new Promise((resolve) => {
              waiters.push(() => resolve({ value: queue.shift()!, done: false }));
            });
          },
        }),
      },
    },
  };
}

const SEND = { to: 'ruba@example.com', subject: 'Minuta' };
let gmail: MockUpstream;
let now: number;

beforeEach(() => {
  gmail = new MockUpstream('gmail');
  now = 1_000_000;
});

async function wire() {
  const testIO = makeIO();
  const cli = new CliChannel(testIO.io);
  let idc = 0;
  const engine = new GatewayEngine({
    upstreams: new Map([['gmail', gmail]]),
    channels: [cli],
    now: () => now,
    idGen: () => `cli-${idc++}`,
    ttlMs: { external: 60_000, irreversible: 60_000 },
  });
  await engine.start();
  return { engine, cli, testIO };
}

describe('canal CLI end-to-end', () => {
  it('item retenido se imprime con fields payload-derived', async () => {
    const { engine, testIO } = await wire();
    await engine.intercept('openclaw', 'gmail__send_message', SEND, { openWorldHint: true });
    const text = testIO.output.join('');
    expect(text).toContain('PENDIENTE');
    expect(text).toContain('ruba@example.com'); // verbatim del payload
    expect(text).toContain('openclaw');
  });

  it('approve por comando ejecuta exactamente una vez en upstream', async () => {
    const { engine, testIO } = await wire();
    const r = await engine.intercept('openclaw', 'gmail__send_message', SEND, {
      openWorldHint: true,
    });
    if (r.status !== 'pending_approval') throw new Error('expected pending');
    testIO.pushLine(`approve ${r.itemId.slice(0, 8)}`);
    await new Promise((res) => setTimeout(res, 50));
    expect(gmail.calls).toHaveLength(1);
    expect(gmail.calls[0]).toEqual({ name: 'send_message', args: SEND });
    const text = testIO.output.join('');
    expect(text).toContain('executed');
  });

  it('deny con nota no ejecuta y el feedback llega al agente', async () => {
    const { engine, testIO } = await wire();
    const r = await engine.intercept('openclaw', 'gmail__send_message', SEND, {
      openWorldHint: true,
    });
    if (r.status !== 'pending_approval') throw new Error('expected pending');
    testIO.pushLine(`deny ${r.itemId.slice(0, 8)} no es el tono`);
    await new Promise((res) => setTimeout(res, 50));
    expect(gmail.calls).toHaveLength(0);
    expect(engine.checkStatus('openclaw', r.itemId).note).toBe('no es el tono');
  });

  it('el fingerprint del approve es el de la proyección local — anti-TOCTOU por construcción', async () => {
    const { engine, testIO } = await wire();
    const r = await engine.intercept('openclaw', 'gmail__send_message', SEND, {
      openWorldHint: true,
    });
    if (r.status !== 'pending_approval') throw new Error('expected pending');
    testIO.pushLine(`approve ${r.itemId.slice(0, 8)}`);
    await new Promise((res) => setTimeout(res, 50));
    // si el canal hubiera enviado fingerprint vacío o incorrecto, no ejecutaría
    expect(gmail.calls).toHaveLength(1);
  });

  it('id desconocido no produce decisión', async () => {
    const { testIO } = await wire();
    testIO.pushLine('approve zzzzzzzz');
    await new Promise((res) => setTimeout(res, 50));
    expect(testIO.output.join('')).toContain('id desconocido');
    expect(gmail.calls).toHaveLength(0);
  });

  it('ls muestra la bandeja actual', async () => {
    const { engine, testIO } = await wire();
    await engine.intercept('openclaw', 'gmail__send_message', SEND, { openWorldHint: true });
    testIO.pushLine('ls');
    await new Promise((res) => setTimeout(res, 50));
    expect(testIO.output.join('')).toContain('pending');
  });
});
