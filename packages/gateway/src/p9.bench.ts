// P9 — el cache de tools/list: agregación O(upstreams×tools) por request
// vs hit O(1). Medido directamente sobre la lógica de construcción.
import { describe, bench } from 'vitest';

function buildList(serverIds: string[], upstreamTools: (s: string) => string[]) {
  const tools: Array<{ name: string; description: string; inputSchema: object }> = [];
  for (const id of serverIds) {
    for (const tool of upstreamTools(id)) {
      tools.push({
        name: `${id}__${tool}`,
        description: `[${id}] ${tool}`,
        inputSchema: { type: 'object' },
      });
    }
  }
  return tools;
}

// escenario realista: 5 upstreams × 40 tools c/u = 200 tools agregadas
const serverIds = ['gmail', 'calendar', 'notion', 'slack', 'github'];
const upstreamTools = () => Array.from({ length: 40 }, (_, i) => `tool_${i}`);

describe('P9 — agregación tools/list', () => {
  bench('sin cache — rebuild por request (1000x simulado)', () => {
    for (let i = 0; i < 1000; i++) buildList(serverIds, upstreamTools);
  });
  bench('con cache — hit O(1) (1000x simulado)', () => {
    const cached = buildList(serverIds, upstreamTools);
    for (let i = 0; i < 1000; i++) void cached;
  });
});
