// Servidor HTTP del daemon — tres superficies en un solo proceso persistente:
//
//   POST/GET/DELETE /mcp      — MCP streamable para agentes (multi-sesión)
//   GET  /surface             — SSE de SurfaceEvents para canales remotos (la isla)
//   POST /decide              — DecisionMessages de canales remotos autenticados
//
// Auth: bearer token aleatorio generado al boot en <dataDir>/daemon-token.
// Lo local no es lo mismo que lo confiable: el token separa "proceso del
// usuario que leyó el archivo" de "cualquier cosa que habla HTTP".

import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { randomUUID } from 'node:crypto';
import { writeFile, mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type {
  GatewayEngine,
  Channel,
  ChannelCapabilities,
  DecisionSink,
  ToolAnnotations,
} from '@kyro/gateway';
import { createKyroServer } from '@kyro/gateway';
import { parseDecisionMessage, type SurfaceEvent } from '@kyro/protocol';

// ---- hub SSE: un canal más que reenvía el bus a clientes remotos ----

export class SurfaceHub implements Channel {
  readonly id = 'surface-hub';
  readonly securityClass = 'internal' as const;
  readonly capabilities: ChannelCapabilities = { decisions: true, notes: true, richText: true };

  private readonly clients = new Set<ServerResponse>();
  private readonly projection = new Map<string, import('@kyro/protocol').ActionableItem>();
  private sink: DecisionSink | null = null;

  async start(sink: DecisionSink): Promise<void> {
    this.sink = sink;
  }
  async stop(): Promise<void> {
    for (const res of this.clients) res.end();
    this.clients.clear();
  }

  addClient(res: ServerResponse): void {
    // cliente tardío recibe snapshot del presente — la bandeja no es el feed (spec 003 §3)
    this.sendTo(res, { v: 1, type: 'snapshot', items: [...this.projection.values()] });
    this.clients.add(res);
    res.on('close', () => this.clients.delete(res));
  }

  /// snapshot inicial para un cliente que se conecta — el engine lo emite al
  /// arrancar, pero clientes tardíos necesitan el estado actual, no el feed
  sendTo(res: ServerResponse, event: SurfaceEvent): void {
    res.write(`data: ${JSON.stringify(event)}\n\n`);
  }

  async publish(event: SurfaceEvent): Promise<void> {
    const line = `data: ${JSON.stringify(event)}\n\n`;
    for (const res of this.clients) {
      try {
        res.write(line);
      } catch {
        this.clients.delete(res);
      }
    }
  }

  decide(raw: unknown, channelId: string): { ok: boolean; error?: string } {
    if (!this.sink) return { ok: false, error: 'hub no iniciado' };
    const decision = parseDecisionMessage(raw);
    if (!decision) return { ok: false, error: 'decisión inválida' };
    this.sink(decision, { channel: channelId });
    return { ok: true };
  }
}

// ---- wiring completo ----

export interface DaemonServerOptions {
  /// hook opcional — main.ts lo usa para persistir reglas calientes al config
  onRuleAdded?: ((rule: { pattern: string; class: string }) => void) | undefined;
  engine: GatewayEngine;
  hub: SurfaceHub;
  port: number;
  dataDir: string;
  upstreamTools: (server: string) => string[];
  annotationsFor: (server: string, tool: string) => ToolAnnotations | undefined;
  serverIds: string[];
}

export async function startDaemonServer(opts: DaemonServerOptions): Promise<{
  close: () => Promise<void>;
  token: string;
}> {
  // token ESTABLE por dataDir: reusar el existente si el archivo ya está.
  // Rotar en cada boot no añade seguridad real (quien leyó el archivo una
  // vez puede releerlo siempre — mismo usuario, mismo acceso) pero sí
  // invalida a las superficies conectadas: la isla leía un token que el
  // daemon nuevo ya no aceptaba — el 'daemon desconectado' recurrente.
  await mkdir(opts.dataDir, { recursive: true });
  let token: string;
  try {
    const existing = await readFile(join(opts.dataDir, 'daemon-token'), 'utf8');
    token = existing.trim().length >= 32 ? existing.trim() : randomUUID();
  } catch {
    token = randomUUID();
  }

  // sesiones MCP: sessionId → transport, y sessionId → identidad del agente.
  // v1: la identidad viene del clientInfo self-declarado del initialize —
  // loopback local. Identidad autenticada por agente es trabajo futuro
  // (spec 002 — multi-agente agregado).
  const sessions = new Map<
    string,
    { transport: StreamableHTTPServerTransport; agentRef: { id: string } }
  >();

  const http = createServer((req, res) => {
    void route(req, res).catch((err) => {
      res.writeHead(500).end(String(err));
    });
  });

  async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    // CORS: la isla (webview en localhost:1421) es cross-origin del daemon.
    // auth por token, nada ambiente — un sitio malicioso sin token recibe 401
    res.setHeader('access-control-allow-origin', '*');
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'access-control-allow-methods': 'GET, POST, DELETE, OPTIONS',
        'access-control-allow-headers': 'authorization, content-type',
      }).end();
      return;
    }
    if (req.url === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}');
      return;
    }
    if (!authorized(req)) {
      res.writeHead(401).end('unauthorized');
      return;
    }

    if (req.url === '/surface' && req.method === 'GET') {
      res.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
        connection: 'keep-alive',
      });
      res.write('\n');
      opts.hub.addClient(res);
      return;
    }

    if (req.url === '/decide' && req.method === 'POST') {
      const body = await readBody(req);
      let parsed: unknown;
      try {
        parsed = JSON.parse(body);
      } catch {
        res.writeHead(400).end('{"error":"json inválido"}');
        return;
      }
      const channelId =
        typeof (parsed as { channel?: unknown }).channel === 'string'
          ? ((parsed as { channel: string }).channel as string)
          : 'remote';
      const result = opts.hub.decide(
        (parsed as { decision?: unknown }).decision ?? parsed,
        channelId,
      );
      res
        .writeHead(result.ok ? 200 : 400, { 'content-type': 'application/json' })
        .end(JSON.stringify(result));
      return;
    }

    // F15 — emergency brake: pisar/soltar el freno de la membrana entera
    if (req.url === '/brake' && req.method === 'POST') {
      const body = await readBody(req);
      let action: string | undefined;
      try {
        action = (JSON.parse(body) as { action?: string }).action;
      } catch {
        /* body vacío también vale — default toggle */
      }
      if (action === 'engage') opts.engine.engageBrake();
      else if (action === 'release') opts.engine.releaseBrake();
      else {
        res.writeHead(400).end('{"error":"action debe ser engage|release"}');
        return;
      }
      res
        .writeHead(200, { 'content-type': 'application/json' })
        .end(JSON.stringify({ ok: true, engaged: opts.engine.brakeEngaged }));
      return;
    }

    // F1 — grants activos: diagnóstico para superficies
    if (req.url === '/grants' && req.method === 'GET') {
      res
        .writeHead(200, { 'content-type': 'application/json' })
        .end(JSON.stringify({ grants: opts.engine.listGrants(), brake: opts.engine.brakeEngaged }));
      return;
    }

    // F10 — crear regla de manifiesto en caliente. Persistirla en el config
    // es responsabilidad del caller de daemon (main.ts vía hook opcional).
    if (req.url === '/rules' && req.method === 'POST') {
      const body = await readBody(req);
      let parsed: { pattern?: unknown; class?: unknown };
      try {
        parsed = JSON.parse(body) as typeof parsed;
      } catch {
        res.writeHead(400).end('{"error":"json inválido"}');
        return;
      }
      const validClasses = ['read', 'reversible', 'irreversible', 'external'];
      if (
        typeof parsed.pattern !== 'string' ||
        !/^[^/]+\/[^/]+$/.test(parsed.pattern) ||
        typeof parsed.class !== 'string' ||
        !validClasses.includes(parsed.class)
      ) {
        res.writeHead(400).end('{"error":"pattern server/tool y class válida requeridos"}');
        return;
      }
      const rule = opts.engine.addManifestRule(
        parsed.pattern,
        parsed.class as 'read' | 'reversible' | 'irreversible' | 'external',
      );
      opts.onRuleAdded?.(rule);
      res
        .writeHead(200, { 'content-type': 'application/json' })
        .end(JSON.stringify({ ok: true, rule }));
      return;
    }

    // F13 — presencia de agentes vista por la membrana
    if (req.url === '/agents' && req.method === 'GET') {
      res
        .writeHead(200, { 'content-type': 'application/json' })
        .end(JSON.stringify({ agents: opts.engine.listAgents() }));
      return;
    }

    // F19 — métricas de la membrana misma
    if (req.url === '/metrics' && req.method === 'GET') {
      res
        .writeHead(200, { 'content-type': 'application/json' })
        .end(JSON.stringify({ metrics: opts.engine.metrics(), brake: opts.engine.brakeEngaged }));
      return;
    }

    if (req.url === '/mcp') {
      await handleMcp(req, res);
      return;
    }

    res.writeHead(404).end('not found');
  }

  function authorized(req: IncomingMessage): boolean {
    const header = req.headers.authorization ?? '';
    return header === `Bearer ${token}`;
  }

  async function handleMcp(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const sessionId = req.headers['mcp-session-id'] as string | undefined;
    const session = sessionId ? sessions.get(sessionId) : undefined;

    if (!session) {
      // nueva sesión — la identidad del agente se captura del initialize
      const agentRef = { id: 'unknown-agent' };
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        onsessioninitialized: (sid) => {
          sessions.set(sid, { transport, agentRef });
        },
      });
      const server = createKyroServer({
        engine: opts.engine,
        agentId: () => agentRef.id,
        serverIds: opts.serverIds,
        upstreamTools: opts.upstreamTools,
        annotationsFor: opts.annotationsFor,
      });
      transport.onclose = () => {
        for (const [sid, s] of sessions) if (s.transport === transport) sessions.delete(sid);
      };
      await server.connect(transport);
      // captura clientInfo ANTES de que el transport procese el initialize —
      // el body ya está disponible en el buffer del request
      const body = await readBody(req);
      captureAgentName(body, agentRef);
      await transport.handleRequest(req, res, JSON.parse(body));
      return;
    }

    if (req.method === 'POST') {
      const body = await readBody(req);
      await session.transport.handleRequest(req, res, JSON.parse(body));
    } else {
      await session.transport.handleRequest(req, res);
    }
  }

  function captureAgentName(body: string, agentRef: { id: string }): void {
    try {
      const msg = JSON.parse(body) as {
        method?: string;
        params?: { clientInfo?: { name?: string } };
      };
      if (msg.method === 'initialize' && typeof msg.params?.clientInfo?.name === 'string') {
        agentRef.id = msg.params.clientInfo.name;
      }
    } catch {
      // identidad desconocida — sigue 'unknown-agent', la membrana no depende de ella
    }
  }

  await new Promise<void>((resolve) => {
    http.listen(opts.port, '127.0.0.1', resolve);
  });

  // bind exitoso — ahora sí el archivo publica la verdad del proceso vivo
  await mkdir(opts.dataDir, { recursive: true });
  await writeFile(join(opts.dataDir, 'daemon-token'), token, { mode: 0o600 });
  await writeFile(join(opts.dataDir, 'daemon-port'), String(opts.port), { mode: 0o600 });

  return {
    token,
    close: async () => {
      for (const { transport } of sessions.values()) await transport.close();
      await new Promise<void>((resolve) => http.close(() => resolve()));
    },
  };
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}
