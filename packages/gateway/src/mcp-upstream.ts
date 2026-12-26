// Upstream MCP real — adaptador del puerto UpstreamConnection sobre el SDK
// oficial. El núcleo no sabe que existe MCP: solo ve callTool/annotationsFor.
//
// Ciclo de vida (skill kyro-mcp-gateway): tools se descubren una vez en
// connect y se cachean; las anotaciones alimentan la capa 3 del clasificador.

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import type { ToolAnnotations, UpstreamConnection } from './types.js';

export class McpUpstreamConnection implements UpstreamConnection {
  private readonly annotations = new Map<string, ToolAnnotations>();
  private readonly tools = new Set<string>();

  private constructor(
    readonly id: string,
    private readonly client: Client,
  ) {}

  /// Construye sobre cualquier transporte MCP — in-memory para tests,
  /// stdio para procesos reales.
  static async connect(id: string, transport: Transport): Promise<McpUpstreamConnection> {
    const client = new Client({ name: 'kyro-gateway', version: '0.1.0' }, { capabilities: {} });
    await client.connect(transport);
    const conn = new McpUpstreamConnection(id, client);
    await conn.refreshTools();
    return conn;
  }

  /// stdio: spawn del servidor upstream con env controlada. La env se pasa
  /// explícita — credenciales vienen del secret store del host, nunca de
  /// config en texto plano commiteada.
  static async connectStdio(
    id: string,
    command: string,
    args: string[],
    env?: Record<string, string>,
  ): Promise<McpUpstreamConnection> {
    const transport = new StdioClientTransport({
      command,
      args,
      env: env ?? {},
      stderr: 'inherit',
    });
    return McpUpstreamConnection.connect(id, transport);
  }

  private async refreshTools(): Promise<void> {
    const list = await this.client.listTools();
    for (const tool of list.tools) {
      this.tools.add(tool.name);
      if (tool.annotations) {
        const a: ToolAnnotations = {};
        if (tool.annotations.readOnlyHint !== undefined)
          a.readOnlyHint = tool.annotations.readOnlyHint;
        if (tool.annotations.destructiveHint !== undefined)
          a.destructiveHint = tool.annotations.destructiveHint;
        if (tool.annotations.idempotentHint !== undefined)
          a.idempotentHint = tool.annotations.idempotentHint;
        if (tool.annotations.openWorldHint !== undefined)
          a.openWorldHint = tool.annotations.openWorldHint;
        this.annotations.set(tool.name, a);
      }
    }
  }

  annotationsFor(tool: string): ToolAnnotations | undefined {
    return this.annotations.get(tool);
  }

  /// Nombres de tools disponibles — para el agregado del servidor downstream.
  toolNames(): string[] {
    return [...this.tools];
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<unknown> {
    return this.client.callTool({ name, arguments: args });
  }

  async close(): Promise<void> {
    await this.client.close();
  }
}
