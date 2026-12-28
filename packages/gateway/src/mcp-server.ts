// Servidor MCP downstream — la cara del gateway hacia los agentes.
// Agrega las tools de todos los upstreams namespaced (server__tool) más el
// meta-servidor kyro, y traduce tool calls a interceptaciones del engine.
//
// Modelo de identidad v1: una instancia downstream = un agente (stdio es
// un-agente-por-proceso). Multi-agente agregado con sesiones autenticadas
// es trabajo futuro — documentado en spec 002.

import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import type { GatewayEngine } from './engine.js';
import type { ToolAnnotations } from './types.js';

export interface KyroServerOptions {
  engine: GatewayEngine;
  /// lookup de tools y anotaciones por upstream — desacoplado del tipo
  /// concreto de conexión para que los tests puedan inyectar fixtures.
  upstreamTools: (server: string) => string[];
  annotationsFor: (server: string, tool: string) => ToolAnnotations | undefined;
  /// identidad del agente al otro lado de ESTA conexión downstream —
  /// string o lookup lazy (el daemon la resuelve tras el initialize MCP)
  agentId: string | (() => string);
  /// ids de upstreams cuyas tools se agregan namespaced al downstream
  serverIds: string[];
}

const META_TOOLS = [
  {
    name: 'kyro_check_status',
    description: 'Consulta el estado de un item retenido que originaste',
    inputSchema: {
      type: 'object' as const,
      properties: { itemId: { type: 'string' } },
      required: ['itemId'],
    },
  },
  {
    name: 'kyro_list_pending',
    description: 'Lista tus items pendientes de aprobación',
    inputSchema: { type: 'object' as const, properties: {} },
  },
  {
    name: 'kyro_cancel',
    description: 'Cancela un item pendiente que originaste',
    inputSchema: {
      type: 'object' as const,
      properties: { itemId: { type: 'string' } },
      required: ['itemId'],
    },
  },
];

export function createKyroServer(opts: KyroServerOptions): Server {
  const server = new Server({ name: 'kyro', version: '0.1.0' }, { capabilities: { tools: {} } });

  // P9 — cache del catálogo agregado con TTL. tools/list puede ser llamado
  // repetidamente por el agente y la lista solo cambia cuando cambian los
  // upstreams (evento raro en operación). 30s: suficientemente fresco para
  // upstreams recién conectados, suficientemente barato para no importar.
  const TOOLS_CACHE_TTL_MS = 30_000;
  let toolsCache: {
    at: number;
    tools: Array<{ name: string; description: string; inputSchema: object }>;
  } | null = null;

  server.setRequestHandler(ListToolsRequestSchema, async (_req, _extra) => {
    const now = Date.now();
    if (toolsCache && now - toolsCache.at < TOOLS_CACHE_TTL_MS) {
      return { tools: toolsCache.tools };
    }
    // las tools upstream expuestas se derivan de los servers registrados en
    // el engine — el lookup las nombra sin namespace y aquí se namespacean
    const tools: Array<{ name: string; description: string; inputSchema: object }> = [
      ...META_TOOLS,
    ];
    for (const upstreamId of opts.serverIds) {
      for (const tool of opts.upstreamTools(upstreamId)) {
        tools.push({
          name: `${upstreamId}__${tool}`,
          description: `[${upstreamId}] ${tool}`,
          inputSchema: { type: 'object' },
        });
      }
    }
    toolsCache = { at: now, tools };
    return { tools };
  });

  const agentId = (): string =>
    typeof opts.agentId === 'function' ? opts.agentId() : opts.agentId;

  server.setRequestHandler(CallToolRequestSchema, async (req, _extra) => {
    const { name } = req.params;
    const args = (req.params.arguments ?? {}) as Record<string, unknown>;

    // meta-servidor kyro
    if (name === 'kyro_check_status') {
      const itemId = typeof args.itemId === 'string' ? args.itemId : '';
      return jsonResult(opts.engine.checkStatus(agentId(), itemId));
    }
    if (name === 'kyro_list_pending') {
      return jsonResult({ pending: opts.engine.listPending(agentId()) });
    }
    if (name === 'kyro_cancel') {
      const itemId = typeof args.itemId === 'string' ? args.itemId : '';
      return jsonResult({ cancelled: await opts.engine.cancel(agentId(), itemId) });
    }

    // validación de catálogo: una tool que no existe en el upstream se
    // rechaza antes de interceptar — no se retiene basura ni se deja que
    // un upstream reciba nombres inventados
    const sep = name.indexOf('__');
    const known = sep > 0 && opts.upstreamTools(name.slice(0, sep)).includes(name.slice(sep + 2));
    if (!known) return errorResult(`unknown_tool: ${name}`);

    const annotations = lookupAnnotations(opts, name);
    const outcome = await opts.engine.intercept(agentId(), name, args, annotations);

    switch (outcome.status) {
      case 'executed':
        // pass-through transparente — el resultado del upstream tal cual
        if (isMcpResult(outcome.result)) return outcome.result;
        return jsonResult(outcome.result ?? { ok: true });
      case 'pending_approval':
        return jsonResult({
          status: 'pending_approval',
          itemId: outcome.itemId,
          expiresAt: outcome.expiresAt,
          message:
            'Retenido para aprobación humana. Consulta kyro_check_status o informa al usuario que queda pendiente.',
        });
      case 'policy_denied':
        return errorResult(`policy_denied: ${outcome.reason}`);
      case 'upstream_unavailable':
        return errorResult(`upstream_unavailable: ${outcome.server}`);
      case 'upstream_error':
        return errorResult(`upstream_error: ${outcome.message}`);
      case 'unknown_tool':
        return errorResult(`unknown_tool: ${outcome.tool}`);
    }
  });

  return server;
}

function lookupAnnotations(
  opts: KyroServerOptions,
  namespaced: string,
): ToolAnnotations | undefined {
  const sep = namespaced.indexOf('__');
  if (sep <= 0) return undefined;
  return opts.annotationsFor(namespaced.slice(0, sep), namespaced.slice(sep + 2));
}

function jsonResult(value: unknown) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(value, null, 2) }] };
}

function errorResult(message: string) {
  return { content: [{ type: 'text' as const, text: message }], isError: true };
}

function isMcpResult(x: unknown): x is { content: Array<{ type: string }> } {
  return typeof x === 'object' && x !== null && Array.isArray((x as { content?: unknown }).content);
}

/// Sweep periódico de expiración — devuelve función de stop.
export function startExpirySweep(engine: GatewayEngine, intervalMs = 30_000): () => void {
  const timer = setInterval(() => {
    void engine.expireSweep();
  }, intervalMs);
  timer.unref?.();
  return () => clearInterval(timer);
}
