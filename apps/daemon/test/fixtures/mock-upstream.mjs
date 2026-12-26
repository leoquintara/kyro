// Upstream MCP stdio zero-dep para tests de producción.
// Habla MCP sobre JSON-RPC newline-delimited directamente — sin SDK, porque
// un proceso hijo spawneado no hereda el loader PnP de yarn. Es exactamente
// la situación de un upstream real instalado por fuera (npx, binarios).
//
// Implementa el mínimo del handshake: initialize, initialized, tools/list,
// tools/call, ping — suficiente para interoperar con un client MCP real.

const TOOLS = [
  {
    name: 'send_message',
    description: 'envía',
    inputSchema: { type: 'object' },
    annotations: { openWorldHint: true },
  },
  {
    name: 'list_things',
    description: 'lista',
    inputSchema: { type: 'object' },
    annotations: { readOnlyHint: true },
  },
];

let buffer = '';
process.stdin.on('data', (chunk) => {
  buffer += chunk.toString('utf8');
  let idx;
  while ((idx = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, idx).trim();
    buffer = buffer.slice(idx + 1);
    if (line) handle(line);
  }
});

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + '\n');
}

function handle(line) {
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }
  const { id, method, params } = msg;
  if (method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: params?.protocolVersion ?? '2025-03-26',
        capabilities: { tools: {} },
        serverInfo: { name: 'mock-stdio', version: '0.0.1' },
      },
    });
    return;
  }
  if (method === 'notifications/initialized' || method === 'notifications/cancelled') return;
  if (method === 'ping') return send({ jsonrpc: '2.0', id, result: {} });
  if (method === 'tools/list') return send({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
  if (method === 'tools/call') {
    return send({
      jsonrpc: '2.0',
      id,
      result: {
        content: [
          {
            type: 'text',
            text: JSON.stringify({ executed: params?.name, args: params?.arguments }),
          },
        ],
      },
    });
  }
  if (id !== undefined) {
    send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'method not found' } });
  }
}
