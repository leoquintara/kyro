// benchmark del engine — ronda 12: throughput de intercepción.
import { bench, describe } from 'vitest';
import { GatewayEngine } from './engine';
import type { AuditEntry, Channel, UpstreamConnection } from './types';
import type { SurfaceEvent } from '@kyro/protocol';

const upstream: UpstreamConnection = {
  id: 'gmail',
  async callTool() {
    return { ok: true };
  },
};
const channel: Channel = {
  id: 'noop',
  securityClass: 'internal',
  capabilities: { decisions: true, notes: true, richText: false },
  async start() {},
  async publish(_e: SurfaceEvent) {},
  async stop() {},
};
const audit = { record(_e: AuditEntry) {} };

function makeEngine() {
  let n = 0;
  return new GatewayEngine({
    upstreams: new Map([['gmail', upstream]]),
    channels: [channel],
    audit,
    now: () => 1_000_000,
    idGen: () => `b-${n++}`,
    ttlMs: { external: 60_000, irreversible: 60_000 },
  });
}

describe('throughput del engine', () => {
  const engine = makeEngine();
  let i = 0;
  bench('intercept → hold (external)', async () => {
    await engine.intercept(
      'agent',
      'gmail__send_message',
      { to: `u${i++}@x.com` },
      {
        openWorldHint: true,
      },
    );
  });
  bench('intercept → read passthrough', async () => {
    await engine.intercept('agent', 'gmail__list_messages', {}, { readOnlyHint: true });
  });
});
