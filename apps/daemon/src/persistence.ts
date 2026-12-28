// Persistencia de items — implementada COMO UN CANAL interno.
// Recibe cada upsert/snapshot del bus y reescribe el archivo JSON atómico.
// Nada especial, ningún hook privilegiado: everything is a plugin, también
// la persistencia.
//
// Escritura atómica: tmp + rename — un crash a mitad de escritura jamás
// deja un archivo corrupto a medias.

import { writeFile, rename, mkdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { Channel, ChannelCapabilities, DecisionSink } from '@kyro/gateway';
import { parseActionableItem, type ActionableItem, type SurfaceEvent } from '@kyro/protocol';

export class PersistenceChannel implements Channel {
  readonly id = 'persistence';
  readonly securityClass = 'internal' as const;
  readonly capabilities: ChannelCapabilities = {
    decisions: false,
    notes: false,
    richText: false,
  };

  private readonly items = new Map<string, ActionableItem>();
  private writing: Promise<void> = Promise.resolve();
  private dirty = false;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly filePath: string,
    private readonly coalesceMs = 250,
  ) {}

  async start(_sink: DecisionSink): Promise<void> {}
  async stop(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    if (this.dirty) await this.flush(); // nunca morir con dirty sin escribir
    await this.writing;
  }

  async publish(event: SurfaceEvent): Promise<void> {
    if (event.type === 'snapshot') {
      // el snapshot inicial del boot lo ignoramos — la verdad ya la tenemos del archivo
      return;
    }
    if (event.type === 'remove') {
      this.items.delete(event.id);
    } else {
      this.items.set(event.item.id, event.item);
    }
    // P5 — write-coalescing: ráfagas de upserts (approve→executing→executed)
    // colapsan en UNA escritura tras 250ms de quietud. El archivo es caché
    // de recovery, no log transaccional — el lag acotado es el trade correcto.
    this.dirty = true;
    if (this.coalesceMs <= 0) {
      // modo estricto — tests y deployments que prefieren durabilidad inmediata
      this.dirty = false;
      await this.flush();
      return;
    }
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      if (this.dirty) void this.flush();
    }, this.coalesceMs);
  }

  /// Hidrata desde el bus: al boot el daemon carga el archivo y llama seed
  /// con los items — la colección local arranca del estado persistido.
  seed(items: ActionableItem[]): void {
    this.items.clear();
    for (const item of items) this.items.set(item.id, item);
  }

  private flush(): Promise<void> {
    this.dirty = false;
    // serializa escrituras — nunca dos flushes concurrentes al mismo archivo
    this.writing = this.writing.then(() => this.writeAtomic());
    return this.writing;
  }

  private async writeAtomic(): Promise<void> {
    const tmp = this.filePath + '.tmp';
    const data = JSON.stringify([...this.items.values()], null, 2);
    await mkdir(dirname(this.filePath), { recursive: true });
    await writeFile(tmp, data, 'utf8');
    await rename(tmp, this.filePath);
  }
}

/// Carga items persistidos aplicando la postura fail-closed de restart:
/// un item en 'approved'/'executing' cuando murió el daemon tiene outcome
/// DESCONOCIDO — quizá ejecutó, quizá no. Re-ejecutar violaría exactly-once,
/// devolverlo a pending tentaría doble ejecución. Resolución segura: failed
/// con evidencia, visible para el humano, que decide si re-propone.
export async function loadPersistedItems(filePath: string): Promise<ActionableItem[]> {
  let raw: string;
  try {
    raw = await readFile(filePath, 'utf8');
  } catch {
    return []; // sin archivo → arranque en frío, no es error
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return []; // archivo corrupto → arranque en frío antes que operar estado dudoso
  }
  if (!Array.isArray(parsed)) return [];
  const items: ActionableItem[] = [];
  for (const entry of parsed) {
    const item = parseActionableItem(entry);
    if (!item) continue; // forma inválida se descarta — nunca hidratar basura
    if (item.mode === 'approval' && (item.state === 'approved' || item.state === 'executing')) {
      items.push({
        ...item,
        state: 'failed',
        holdReason: 'daemon reiniciado durante ejecución — outcome desconocido, fail-closed',
      });
    } else {
      items.push(item);
    }
  }
  return items;
}

export function defaultItemsPath(dataDir: string): string {
  return join(dataDir, 'items.json');
}
