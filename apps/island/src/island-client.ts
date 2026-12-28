// island-client — la isla como canal remoto (spec 003).
// Cliente del surface bridge del daemon: SSE de SurfaceEvents por fetch
// streaming (EventSource nativo no admite Authorization header) + POST de
// DecisionMessages. Framework-free e inyectable — los tests no necesitan DOM.
//
// La isla es clase internal: corre en el host del usuario con el token leído
// del archivo del daemon. Su proyección es el tray completo.

import { parseSurfaceEvent, type ActionableItem } from '@kyro/protocol';

export interface IslandClientOptions {
  baseUrl: string;
  token: string;
  /// inyectables para tests
  fetchFn?: typeof fetch;
  onItems?: (items: ActionableItem[]) => void;
  onDisconnect?: (error?: string) => void;
}

export interface DecideResult {
  ok: boolean;
  error?: string;
}

export class IslandClient {
  private readonly items = new Map<string, ActionableItem>();
  private readonly fetchFn: typeof fetch;
  lastError: string | undefined;
  private abort: AbortController | null = null;

  constructor(private readonly opts: IslandClientOptions) {
    this.fetchFn = opts.fetchFn ?? ((input, init) => fetch(input, init));
  }

  tray(): ActionableItem[] {
    return [...this.items.values()].sort((a, b) => a.createdAt - b.createdAt);
  }

  /// SSE sobre fetch streaming — parseo manual de `data:` frames.
  /// Reconexión con backoff: el daemon puede reiniciarse y la isla sobrevive.
  async connect(): Promise<void> {
    this.abort = new AbortController();
    let backoff = 500;
    while (!this.abort.signal.aborted) {
      try {
        await this.stream();
        backoff = 500; // stream cerrado limpio — backoff reset
      } catch (err) {
        // el error NO se traga — la isla lo muestra; adivinar no es depurar
        this.lastError = err instanceof Error ? err.message : String(err);
      }
      if (this.abort.signal.aborted) break;
      this.opts.onDisconnect?.(this.lastError);
      await sleep(backoff);
      backoff = Math.min(backoff * 2, 10_000);
    }
  }

  disconnect(): void {
    this.abort?.abort();
  }

  private async stream(): Promise<void> {
    const init: RequestInit = {
      headers: { authorization: `Bearer ${this.opts.token}`, accept: 'text/event-stream' },
    };
    if (this.abort) init.signal = this.abort.signal;
    const res = await this.fetchFn(`${this.opts.baseUrl}/surface`, init);
    if (!res.ok || !res.body) throw new Error(`surface ${res.status}`);
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      buffer += decoder.decode(value, { stream: true });
      let idx;
      while ((idx = buffer.indexOf('\n\n')) >= 0) {
        const frame = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        this.handleFrame(frame);
      }
    }
  }

  private handleFrame(frame: string): void {
    const dataLine = frame.split('\n').find((l) => l.startsWith('data:'));
    if (!dataLine) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(dataLine.slice(5).trim());
    } catch {
      return;
    }
    const event = parseSurfaceEvent(parsed);
    if (!event) return; // forma inválida se descarta — nunca renderizar basura
    if (event.type === 'snapshot') {
      this.items.clear();
      for (const item of event.items) this.items.set(item.id, item);
    } else if (event.type === 'remove') {
      this.items.delete(event.id);
    } else {
      this.items.set(event.item.id, event.item);
    }
    this.opts.onItems?.(this.tray());
  }

  /// El fingerprint lo toma de la proyección local — aprobar es testificar
  /// lo mostrado, no lo supuesto (anti-TOCTOU por construcción).
  async approve(itemId: string): Promise<DecideResult> {
    const item = this.items.get(itemId);
    if (!item || item.mode !== 'approval') return { ok: false, error: 'item desconocido' };
    return this.decide({ v: 1, type: 'approve', id: itemId, fingerprint: item.fingerprint });
  }

  async deny(itemId: string, note?: string): Promise<DecideResult> {
    const decision: { v: 1; type: 'deny'; id: string; note?: string } = {
      v: 1,
      type: 'deny',
      id: itemId,
    };
    if (note) decision.note = note;
    return this.decide(decision);
  }

  async ack(itemId: string): Promise<DecideResult> {
    return this.decide({ v: 1, type: 'ack', id: itemId });
  }

  /// F6 — aprobar con edición: el humano corrige los argumentos y firma
  /// exactamente lo editado. editedArguments es reemplazo COMPLETO.
  async approveEdited(
    itemId: string,
    editedArguments: Record<string, unknown>,
  ): Promise<DecideResult> {
    const item = this.items.get(itemId);
    if (!item || item.mode !== 'approval') return { ok: false, error: 'item desconocido' };
    return this.decide({
      v: 1,
      type: 'approve',
      id: itemId,
      fingerprint: item.fingerprint,
      editedArguments,
    });
  }

  /// F1 — aprobar y confiar: ejecuta este y autonomiza agent+kind por durationMs
  async grant(itemId: string, durationMs: number): Promise<DecideResult> {
    const item = this.items.get(itemId);
    if (!item || item.mode !== 'approval') return { ok: false, error: 'item desconocido' };
    return this.decide({
      v: 1,
      type: 'grant',
      id: itemId,
      fingerprint: item.fingerprint,
      durationMs,
    });
  }

  /// F11 — crear regla de manifiesto en caliente: la política aprende
  /// desde la card que retuvo la acción. Persiste en el config del daemon.
  async addRule(
    pattern: string,
    riskClass: 'read' | 'reversible' | 'irreversible' | 'external',
  ): Promise<boolean> {
    try {
      const res = await this.fetchFn(`${this.opts.baseUrl}/rules`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${this.opts.token}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ pattern, class: riskClass }),
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  /// F3 — posponer: el item vuelve a pending tras durationMs
  async snooze(itemId: string, durationMs: number): Promise<DecideResult> {
    return this.decide({ v: 1, type: 'snooze', id: itemId, durationMs });
  }

  /// F13 — agentes vistos por la membrana, para presencia en la cabecera
  async agents(): Promise<Array<{ agent: string; lastSeen: number }>> {
    try {
      const res = await this.fetchFn(`${this.opts.baseUrl}/agents`, {
        headers: { authorization: `Bearer ${this.opts.token}` },
      });
      if (!res.ok) return [];
      const body = (await res.json()) as { agents?: Array<{ agent: string; lastSeen: number }> };
      return body.agents ?? [];
    } catch {
      return [];
    }
  }

  /// F15 — pisar/soltar el freno de emergencia de la membrana entera
  async brake(engage: boolean): Promise<boolean> {
    try {
      const res = await this.fetchFn(`${this.opts.baseUrl}/brake`, {
        method: 'POST',
        headers: { authorization: `Bearer ${this.opts.token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ action: engage ? 'engage' : 'release' }),
      });
      if (!res.ok) return false;
      const body = (await res.json()) as { engaged?: boolean };
      return body.engaged === engage;
    } catch {
      return false;
    }
  }

  private async decide(decision: unknown): Promise<DecideResult> {
    try {
      const res = await this.fetchFn(`${this.opts.baseUrl}/decide`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${this.opts.token}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ channel: 'island', decision }),
      });
      const body = (await res.json()) as { ok: boolean; error?: string };
      return body;
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
