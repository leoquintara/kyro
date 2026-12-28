// Store de items + máquina de estados — spec protocol/001 §2.
// Las transiciones válidas son el contrato de seguridad exactly-once:
//
//   pending  → approved | denied | expired | cancelled
//   approved → executing
//   executing → executed | failed
//   executed/denied/expired/cancelled/failed → TERMINALES, inmutables
//
// Un item aprobado ejecuta exactamente una vez porque solo existe UN camino
// hacia executing y la transición es atómica check-and-set: dos resoluciones
// concurrentes no pueden ambas pasar por pending → executing.

import type { ActionableItem, ApprovalItem, ApprovalState, NoticeState } from '@kyro/protocol';

const TERMINAL: readonly ApprovalState[] = ['executed', 'denied', 'expired', 'cancelled', 'failed'];

const TRANSITIONS: Record<ApprovalState, readonly ApprovalState[]> = {
  pending: ['approved', 'denied', 'expired', 'cancelled', 'snoozed'],
  // snoozed puede despertar a pending — o resolverse/expirar dormido
  snoozed: ['pending', 'denied', 'expired', 'cancelled'],
  approved: ['executing'],
  executing: ['executed', 'failed'],
  executed: [],
  denied: [],
  expired: [],
  cancelled: [],
  failed: [],
};

export class ItemStore {
  private readonly items = new Map<string, ActionableItem>();

  add(item: ActionableItem): void {
    if (this.items.has(item.id)) throw new Error(`item duplicado: ${item.id}`);
    this.items.set(item.id, item);
  }

  get(id: string): ActionableItem | undefined {
    return this.items.get(id);
  }

  all(): ActionableItem[] {
    return [...this.items.values()];
  }

  /// Reinforcement anti-duplicado: un approval pending con la misma dedupKey.
  findPendingByDedupKey(dedupKey: string): ApprovalItem | undefined {
    for (const item of this.items.values()) {
      if (item.mode === 'approval' && item.state === 'pending' && item.dedupKey === dedupKey) {
        return item;
      }
    }
    return undefined;
  }

  /// Pending approvals cuya ventana expiró — los saca el sweep.
  expirableApprovals(now: number): ApprovalItem[] {
    const out: ApprovalItem[] = [];
    for (const item of this.items.values()) {
      if (
        item.mode === 'approval' &&
        item.state === 'pending' &&
        item.expiresAt !== undefined &&
        now > item.expiresAt
      ) {
        out.push(item);
      }
    }
    return out;
  }

  isTerminal(state: ApprovalState): boolean {
    return TERMINAL.includes(state);
  }

  /// P1 — items en estado terminal, más viejos primero. Los usa el sweep
  /// de evicción: la memoria de la bandeja es acotada por diseño.
  terminalItemsOldestFirst(): ApprovalItem[] {
    const out: ApprovalItem[] = [];
    for (const item of this.items.values()) {
      if (item.mode === 'approval' && TERMINAL.includes(item.state)) out.push(item);
    }
    return out.sort((a, b) => a.createdAt - b.createdAt);
  }

  /// Todos los snoozed — el sweep decide expirarlos o despertarlos (F3)
  snoozedItems(): ApprovalItem[] {
    const out: ApprovalItem[] = [];
    for (const item of this.items.values()) {
      if (item.mode === 'approval' && item.state === 'snoozed') out.push(item);
    }
    return out;
  }

  remove(id: string): boolean {
    return this.items.delete(id);
  }

  /// Transición atómica de approval: solo aplica `mutate` si el estado actual
  /// está en TRANSITIONS y `to` es válido desde ahí. Devuelve el item mutado
  /// o null si la transición es ilegal — NUNCA muta parcialmente.
  transitionApproval(
    id: string,
    to: ApprovalState,
    mutate: (item: ApprovalItem) => ApprovalItem,
  ): ApprovalItem | null {
    const item = this.items.get(id);
    if (!item || item.mode !== 'approval') return null;
    if (!TRANSITIONS[item.state].includes(to)) return null;
    const next = mutate(item);
    if (next.state !== to) return null;
    this.items.set(id, next);
    return next;
  }

  transitionNotice(
    id: string,
    to: NoticeState,
    mutate: (
      item: Extract<ActionableItem, { mode: 'notice' }>,
    ) => Extract<ActionableItem, { mode: 'notice' }>,
  ): Extract<ActionableItem, { mode: 'notice' }> | null {
    const item = this.items.get(id);
    if (!item || item.mode !== 'notice') return null;
    if (item.state !== 'active') return null; // todo estado no-active es terminal
    if (to !== 'acknowledged' && to !== 'dismissed' && to !== 'expired') return null;
    const next = mutate(item);
    if (next.state !== to) return null;
    this.items.set(id, next);
    return next;
  }
}
