// island-client — proyección SSE, decide con echo de fingerprint, resiliencia.

import { describe, it, expect } from 'vitest';
import { IslandClient } from './island-client';
import { fingerprintPayload, type ApprovalItem } from '@kyro/protocol';

function makeItem(id: string): ApprovalItem {
  const payload = { server: 'gmail', tool: 'send_message', arguments: { to: 'x@y.com' } };
  return {
    v: 1,
    id,
    mode: 'approval',
    kind: 'gmail.send_message',
    title: 'gmail.send_message',
    origin: { agent: 'openclaw', server: 'gmail', tool: 'send_message' },
    createdAt: 1,
    payload,
    fingerprint: fingerprintPayload(payload),
    state: 'pending',
  };
}

/// fetch falso que sirve un stream SSE pregrabado y captura POSTs
function fakeFetchHarness(frames: string[]) {
  const posts: Array<{ url: string; body: unknown }> = [];
  const sseBody = frames.map((f) => `data: ${f}\n\n`).join('');
  const fetchFn = (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url);
    if (u.endsWith('/surface')) {
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(sseBody));
          controller.close();
        },
      });
      return new Response(stream, { status: 200 });
    }
    if (u.endsWith('/decide')) {
      posts.push({ url: u, body: JSON.parse(String(init?.body)) });
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }
    return new Response('nf', { status: 404 });
  }) as typeof fetch;
  return { fetchFn, posts };
}

describe('IslandClient', () => {
  it('snapshot hidrata el tray completo', async () => {
    const item = makeItem('a');
    const { fetchFn } = fakeFetchHarness([
      JSON.stringify({ v: 1, type: 'snapshot', items: [item] }),
    ]);
    const seen: unknown[] = [];
    const client = new IslandClient({
      baseUrl: 'http://x',
      token: 't',
      fetchFn,
      onItems: (i) => seen.push(i),
    });
    // correr una pasada del stream (sin loop infinito de reconexión)
    await (client as never as { stream(): Promise<void> }).stream.call(client);
    expect(client.tray()).toHaveLength(1);
    expect(client.tray()[0]?.id).toBe('a');
    expect(seen.length).toBeGreaterThan(0);
  });

  it('upsert actualiza item existente — resolver cierra en la bandeja', async () => {
    const item = makeItem('a');
    const resolved = { ...item, state: 'executed' };
    const { fetchFn } = fakeFetchHarness([
      JSON.stringify({ v: 1, type: 'snapshot', items: [item] }),
      JSON.stringify({ v: 1, type: 'upsert', item: resolved }),
    ]);
    const client = new IslandClient({ baseUrl: 'http://x', token: 't', fetchFn });
    await (client as never as { stream(): Promise<void> }).stream.call(client);
    expect(client.tray()[0]?.state).toBe('executed');
  });

  it('frames inválidos se descartan — nunca renderizar basura', async () => {
    const { fetchFn } = fakeFetchHarness(['{"v":99,"type":"upsert"}', 'not json at all']);
    const client = new IslandClient({ baseUrl: 'http://x', token: 't', fetchFn });
    await (client as never as { stream(): Promise<void> }).stream.call(client);
    expect(client.tray()).toHaveLength(0);
  });

  it('approve envía echo del fingerprint de la proyección — anti-TOCTOU', async () => {
    const item = makeItem('a');
    const { fetchFn, posts } = fakeFetchHarness([
      JSON.stringify({ v: 1, type: 'snapshot', items: [item] }),
    ]);
    const client = new IslandClient({ baseUrl: 'http://x', token: 't', fetchFn });
    await (client as never as { stream(): Promise<void> }).stream.call(client);
    const r = await client.approve('a');
    expect(r.ok).toBe(true);
    expect(posts).toHaveLength(1);
    const sent = posts[0]!.body as {
      channel: string;
      decision: { fingerprint: string; type: string };
    };
    expect(sent.channel).toBe('island');
    expect(sent.decision.fingerprint).toBe(item.fingerprint);
    expect(sent.decision.type).toBe('approve');
  });

  it('approve de item desconocido no hace POST', async () => {
    const { fetchFn, posts } = fakeFetchHarness([]);
    const client = new IslandClient({ baseUrl: 'http://x', token: 't', fetchFn });
    const r = await client.approve('fantasma');
    expect(r.ok).toBe(false);
    expect(posts).toHaveLength(0);
  });

  it('deny con nota viaja al daemon', async () => {
    const item = makeItem('a');
    const { fetchFn, posts } = fakeFetchHarness([
      JSON.stringify({ v: 1, type: 'snapshot', items: [item] }),
    ]);
    const client = new IslandClient({ baseUrl: 'http://x', token: 't', fetchFn });
    await (client as never as { stream(): Promise<void> }).stream.call(client);
    await client.deny('a', 'no es el tono');
    const sent = posts[0]!.body as { decision: { type: string; note?: string } };
    expect(sent.decision.note).toBe('no es el tono');
  });
});
