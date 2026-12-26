// Test end-to-end MCP — la prueba madre del gateway:
//   agente (MCP client) → kyro downstream (MCP server) → engine → upstream (MCP server)
// todo sobre transports in-memory reales del SDK — nada está mockeado salvo
// el canal y el reloj. Lo que aquí pasa, pasa por el protocolo MCP de verdad.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { GatewayEngine } from './engine';
import { McpUpstreamConnection } from './mcp-upstream';
import { createKyroServer } from './mcp-server';
import type { Channel } from './types';
import type { SurfaceEvent } from '@kyro/protocol';

// ---- upstream MCP real con dos tools: una read, una external ----

function makeUpstreamServer(calls: Array<{ name: string; args: unknown }>): Server {
  const server = new Server(
    { name: 'gmail-mock', version: '0.0.1' },
    { capabilities: { tools: {} } },
  );
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [
      {
        name: 'send_message',
        description: 'envía un email',
        inputSchema: { type: 'object' },
        annotations: { openWorldHint: true, destructiveHint: false },
      },
      {
        name: 'list_messages',
        description: 'lista emails',
        inputSchema: { type: 'object' },
        annotations: { readOnlyHint: true },
      },
    ],
  }));
  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    calls.push({ name: req.params.name, args: req.params.arguments });
    return { content: [{ type: 'text' as const, text: JSON.stringify({ upstream: 'ok' }) }] };
  });
  return server;
}

class MemoryChannel implements Channel {
  readonly securityClass = 'internal' as const;
  readonly capabilities = { decisions: true, notes: true, richText: false };
  events: SurfaceEvent[] = [];
  constructor(readonly id: string) {}
  async start(): Promise<void> {}
  async publish(event: SurfaceEvent): Promise<void> {
    this.events.push(event);
  }
  async stop(): Promise<void> {}
}

let now: number;
let upstreamCalls: Array<{ name: string; args: unknown }>;
let agentClient: Client;
let engine: GatewayEngine;
let channel: MemoryChannel;
let closables: Array<() => Promise<void>>;

const SEND_ARGS = { to: 'ruba@example.com', subject: 'Minuta' };

beforeEach(async () => {
  now = 1_000_000;
  upstreamCalls = [];
  closables = [];
  channel = new MemoryChannel('test');

  // upstream MCP server ←→ McpUpstreamConnection
  const upstreamServer = makeUpstreamServer(upstreamCalls);
  const [upClientTransport, upServerTransport] = InMemoryTransport.createLinkedPair();
  await upstreamServer.connect(upServerTransport);
  const upstream = await McpUpstreamConnection.connect('gmail', upClientTransport);
  closables.push(() => upstream.close());

  let idc = 0;
  engine = new GatewayEngine({
    upstreams: new Map([['gmail', upstream]]),
    channels: [channel],
    now: () => now,
    idGen: () => `e2e-${idc++}`,
    ttlMs: { external: 1000, irreversible: 1000 },
  });

  // kyro downstream server ←→ agente MCP client
  const kyroServer = createKyroServer({
    engine,
    agentId: 'openclaw',
    serverIds: ['gmail'],
    upstreamTools: (id) => (id === 'gmail' ? upstream.toolNames() : []),
    annotationsFor: (id, tool) => (id === 'gmail' ? upstream.annotationsFor(tool) : undefined),
  });
  const [downServerTransport, downClientTransport] = InMemoryTransport.createLinkedPair();
  await kyroServer.connect(downServerTransport);
  agentClient = new Client({ name: 'openclaw-test', version: '0.0.1' }, { capabilities: {} });
  await agentClient.connect(downClientTransport);
  closables.push(() => agentClient.close());
});

afterEach(async () => {
  for (const close of closables) await close();
});

function resultText(r: unknown): string {
  const content = (r as { content?: unknown }).content as Array<{ type: string; text?: string }>;
  return content[0]?.text ?? '';
}

describe('MCP end-to-end', () => {
  it('el agente descubre tools namespaced más el meta-servidor kyro', async () => {
    const list = await agentClient.listTools();
    const names = list.tools.map((t) => t.name).sort();
    expect(names).toEqual(
      [
        'gmail__list_messages',
        'gmail__send_message',
        'kyro_cancel',
        'kyro_check_status',
        'kyro_list_pending',
      ].sort(),
    );
  });

  it('read pasa transparente: upstream recibe la llamada y el resultado vuelve tal cual', async () => {
    const r = await agentClient.callTool({ name: 'gmail__list_messages', arguments: {} });
    expect(upstreamCalls).toEqual([{ name: 'list_messages', args: {} }]);
    expect(resultText(r)).toContain('upstream');
  });

  it('external queda retenido: el agente recibe pending_approval y upstream NO ejecuta', async () => {
    const r = await agentClient.callTool({ name: 'gmail__send_message', arguments: SEND_ARGS });
    const parsed = JSON.parse(resultText(r));
    expect(parsed.status).toBe('pending_approval');
    expect(parsed.itemId).toBeTruthy();
    expect(upstreamCalls).toHaveLength(0);
  });

  it('flujo completo: retener → aprobar → upstream ejecuta el payload exacto → agente verifica', async () => {
    const r = await agentClient.callTool({ name: 'gmail__send_message', arguments: SEND_ARGS });
    const { itemId } = JSON.parse(resultText(r));

    // el humano aprueba — resolución directa del engine (el canal es la otra vía)
    const upsert = channel.events
      .filter((e) => e.type === 'upsert')
      .map((e) => (e.type === 'upsert' ? e.item : null))
      .find((i) => i?.id === itemId);
    if (!upsert || upsert.mode !== 'approval') throw new Error('item no publicado');

    const resolution = await engine.resolve(
      { v: 1, type: 'approve', id: itemId, fingerprint: upsert.fingerprint },
      { channel: 'test', approver: 'spice' },
    );
    expect(resolution.status).toBe('executed');
    expect(upstreamCalls).toEqual([{ name: 'send_message', args: SEND_ARGS }]);

    // el agente verifica por el meta-servidor
    const status = await agentClient.callTool({ name: 'kyro_check_status', arguments: { itemId } });
    expect(JSON.parse(resultText(status)).state).toBe('executed');
  });

  it('el agente lista sus pendientes y cancela — sin ejecución', async () => {
    await agentClient.callTool({ name: 'gmail__send_message', arguments: SEND_ARGS });
    const list = await agentClient.callTool({ name: 'kyro_list_pending', arguments: {} });
    const pending = JSON.parse(resultText(list)).pending;
    expect(pending).toHaveLength(1);

    const cancel = await agentClient.callTool({
      name: 'kyro_cancel',
      arguments: { itemId: pending[0].itemId },
    });
    expect(JSON.parse(resultText(cancel)).cancelled).toBe(true);
    expect(upstreamCalls).toHaveLength(0);
  });

  it('tool inexistente → error estructurado, no crash', async () => {
    const r = await agentClient.callTool({ name: 'gmail__no_existe', arguments: {} });
    // la tool no está registrada en ningún upstream: el engine no la conoce
    // pero el servidor la acepta si llega — debe ser error limpio
    expect(r.isError || resultText(r).includes('unknown')).toBeTruthy();
  });
});
