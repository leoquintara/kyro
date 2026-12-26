// Canal CLI — implementación de referencia del contrato de canales (spec 003).
// Clase internal: ve los items completos. REPL de líneas robusto a llegada
// asíncrona — los items se imprimen al llegar, las decisiones son comandos.
//
//   approve <id>        — aprueba (el fingerprint se toma de la proyección local)
//   deny <id> [nota]    — deniega con feedback para el agente
//   ack <id> / dismiss <id>
//   ls                  — bandeja actual
//
// Streams inyectables: los tests alimentan input y capturan output sin TTY.

import type { Channel, ChannelCapabilities, DecisionSink } from '@kyro/gateway';
import type { ActionableItem, ApprovalItem, SurfaceEvent } from '@kyro/protocol';

interface CliIO {
  write: (text: string) => void;
  /// lines emite cada línea de input — readline en producción, array en tests
  lines: AsyncIterable<string>;
}

export class CliChannel implements Channel {
  readonly id = 'cli';
  readonly securityClass = 'internal' as const;
  readonly capabilities: ChannelCapabilities = { decisions: true, notes: true, richText: false };

  private readonly items = new Map<string, ActionableItem>();
  private sink: DecisionSink | null = null;
  private running = false;

  constructor(private readonly io: CliIO) {}

  async start(sink: DecisionSink): Promise<void> {
    this.sink = sink;
    this.running = true;
    this.io.write('kyro cli — approve <id> | deny <id> [nota] | ack <id> | dismiss <id> | ls\n');
    void this.loop();
  }

  async stop(): Promise<void> {
    this.running = false;
  }

  private async loop(): Promise<void> {
    for await (const line of this.io.lines) {
      if (!this.running) break;
      this.handleCommand(line.trim());
    }
  }

  async publish(event: SurfaceEvent): Promise<void> {
    if (event.type === 'snapshot') {
      this.items.clear();
      for (const item of event.items) this.items.set(item.id, item);
      if (event.items.length > 0) this.io.write(`bandeja: ${event.items.length} items\n`);
      return;
    }
    if (event.type === 'remove') {
      this.items.delete(event.id);
      return;
    }
    // upsert
    this.items.set(event.item.id, event.item);
    this.printItem(event.item);
  }

  private printItem(item: ActionableItem): void {
    if (item.mode === 'notice') {
      if (item.state === 'active') this.io.write(`· notice  ${short(item.id)}  ${item.title}\n`);
      return;
    }
    if (item.state === 'pending') {
      this.io.write(
        `\n■ PENDIENTE ${short(item.id)}  ${item.kind}  (agente: ${item.origin.agent})\n`,
      );
      for (const f of item.fields ?? []) this.io.write(`    ${f.label}: ${f.value}\n`);
      if (item.holdReason) this.io.write(`    retenido: ${item.holdReason}\n`);
      return;
    }
    // estados terminales — cierre visible en todos los canales (spec 003 §3)
    this.io.write(`✓ ${short(item.id)} → ${item.state}\n`);
  }

  private handleCommand(line: string): void {
    if (!line || !this.sink) return;
    const [cmd, idArg, ...rest] = line.split(/\s+/);
    if (cmd === 'ls') {
      for (const item of this.items.values()) {
        this.io.write(`  ${short(item.id)}  ${item.state}  ${item.kind}  ${item.title}\n`);
      }
      return;
    }
    if (!cmd || !idArg) return;
    const item = this.findByShort(idArg);
    if (!item) {
      this.io.write(`id desconocido: ${idArg}\n`);
      return;
    }
    if (cmd === 'approve') {
      if (item.mode !== 'approval') return this.io.write('solo approvals se aprueban\n');
      this.sink(
        { v: 1, type: 'approve', id: item.id, fingerprint: item.fingerprint },
        { channel: this.id, approver: 'cli-operator' },
      );
      return;
    }
    if (cmd === 'deny') {
      const decision: { v: 1; type: 'deny'; id: string; note?: string } = {
        v: 1,
        type: 'deny',
        id: item.id,
      };
      const note = rest.join(' ');
      if (note) decision.note = note;
      this.sink(decision, { channel: this.id, approver: 'cli-operator' });
      return;
    }
    if (cmd === 'ack' || cmd === 'dismiss') {
      this.sink({ v: 1, type: cmd, id: item.id }, { channel: this.id, approver: 'cli-operator' });
    }
  }

  private findByShort(prefix: string): ActionableItem | undefined {
    for (const item of this.items.values()) {
      if (item.id.startsWith(prefix) || short(item.id) === prefix) return item;
    }
    return undefined;
  }
}

function short(id: string): string {
  return id.slice(0, 8);
}

/// Factoría de producción: readline sobre process.stdin/stdout.
export async function createCliChannel(): Promise<CliChannel> {
  const readline = await import('node:readline');
  const rl = readline.createInterface({ input: process.stdin, terminal: false });
  return new CliChannel({
    write: (text) => process.stdout.write(text),
    lines: {
      [Symbol.asyncIterator]: () => rl[Symbol.asyncIterator](),
    },
  });
}

export type { ApprovalItem };
