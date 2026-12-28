// main.ts — bandeja de la isla. Render genérico del envelope: kinds abiertos,
// la UI nunca hardcodea servicios (invariante 6). Todo se escapa como texto —
// el contenido viene de agentes y NO es confiable (threat model: inyección
// visual — jamás innerHTML con contenido del agente).

import { IslandClient } from './island-client';
import { demoItems } from './demo';
import type { ActionableItem } from '@kyro/protocol';

function el(tag: string, className?: string, text?: string): HTMLElement {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text; // textContent siempre — nunca html
  return node;
}

function relTime(ts: number): string {
  const mins = Math.max(0, Math.round((Date.now() - ts) / 60000));
  if (mins < 1) return 'ahora';
  if (mins < 60) return `hace ${mins}m`;
  return `hace ${Math.floor(mins / 60)}h`;
}

function expiryText(ts?: number): string | null {
  if (!ts) return null;
  const mins = Math.round((ts - Date.now()) / 60000);
  if (mins <= 0) return 'expirado';
  if (mins < 60) return `expira en ${mins}m`;
  return `expira en ${Math.floor(mins / 60)}h ${mins % 60}m`;
}

// estado compartido de render — los onclick lo usan por closure
interface DecideLike {
  approve: (id: string) => unknown;
  approveEdited?: (id: string, args: Record<string, unknown>) => unknown;
  deny: (id: string, note?: string) => unknown;
  grant?: (id: string, durationMs: number) => unknown;
  brake?: (engage: boolean) => unknown;
}
let decide: DecideLike = {
  approve: () => undefined,
  deny: () => undefined,
};

// estado de edición por item — sobrevive re-renders parciales dentro de la sesión
const editingItems = new Set<string>();
let braking = false;

/// coerción de tipo: el input devuelve string, pero si el valor original era
/// número/boolean y el texto parsea, preservamos el tipo — editar no debe
/// degradar el payload
function coerce(original: unknown, text: string): unknown {
  if (typeof original === 'number' && text.trim() !== '' && !isNaN(Number(text)))
    return Number(text);
  if (typeof original === 'boolean' && (text === 'true' || text === 'false'))
    return text === 'true';
  return text;
}

let currentItems: ActionableItem[] = [];

function render(items: ActionableItem[]): void {
  currentItems = items;
  const tray = document.getElementById('tray');
  const empty = document.getElementById('empty');
  if (!tray || !empty) return;
  tray.replaceChildren();
  const visible = items.filter((i) =>
    i.mode === 'approval' ? i.state === 'pending' : i.state === 'active',
  );
  empty.style.display = visible.length === 0 ? 'block' : 'none';
  const island = document.getElementById('island');
  if (island) island.classList.toggle('compact', visible.length === 0);

  for (const item of visible) {
    if (item.mode === 'notice') {
      const line = el('div', 'notice-line', item.title);
      line.appendChild(el('span', 'nmeta', relTime(item.createdAt)));
      tray.appendChild(line);
      continue;
    }

    const card = el('div', 'item');

    const head = el('div', 'item-head');
    head.appendChild(el('span', 'kind-chip', item.kind));
    const meta = el('span', 'item-meta');
    meta.appendChild(el('b', '', item.origin.agent));
    meta.appendChild(document.createTextNode(` · ${relTime(item.createdAt)}`));
    head.appendChild(meta);
    card.appendChild(head);

    const isEditing = editingItems.has(item.id);
    if (item.fields?.length) {
      const fields = el('div', 'fields');
      for (const f of item.fields) {
        const row = el('div', 'frow');
        row.appendChild(el('span', 'flabel', f.label));
        const val = el('span', 'fvalue', f.value);
        if (isEditing) {
          val.contentEditable = 'true';
          val.spellcheck = false;
          val.dataset.key = f.key;
        }
        row.appendChild(val);
        fields.appendChild(row);
      }
      card.appendChild(fields);
    }

    if (item.holdReason) card.appendChild(el('div', 'holdreason', item.holdReason));

    const exp = expiryText(item.expiresAt);
    if (exp) card.appendChild(el('div', 'expiry', `⏱ ${exp}`));

    const actions = el('div', 'actions');

    if (isEditing) {
      // F6 — aprobar edición: recolectar valores, coerción de tipos, firmar
      const approveEditedBtn = el(
        'button',
        'approve-edited',
        'Aprobar edición',
      ) as HTMLButtonElement;
      approveEditedBtn.onclick = () => {
        const editedArgs: Record<string, unknown> = { ...item.payload.arguments };
        card.querySelectorAll('.fvalue[data-key]').forEach((node) => {
          const key = (node as HTMLElement).dataset.key!;
          const original = item.payload.arguments[key];
          editedArgs[key] = coerce(original, (node as HTMLElement).textContent ?? '');
        });
        editingItems.delete(item.id);
        card.classList.add('resolving');
        void decide.approveEdited?.(item.id, editedArgs);
      };
      const cancelBtn = el('button', 'deny', 'Cancelar') as HTMLButtonElement;
      cancelBtn.onclick = () => {
        editingItems.delete(item.id);
        render(currentItems);
      };
      actions.appendChild(approveEditedBtn);
      actions.appendChild(cancelBtn);
    } else {
      const approveBtn = el('button', 'approve', 'Aprobar') as HTMLButtonElement;
      approveBtn.accessKey = 'a';
      approveBtn.onclick = () => {
        card.classList.add('resolving');
        void decide.approve(item.id);
      };
      const denyBtn = el('button', 'deny', 'Denegar') as HTMLButtonElement;
      denyBtn.accessKey = 'd';
      denyBtn.onclick = () => {
        const note = window.prompt('¿Por qué no? (llega al agente — opcional)') ?? '';
        card.classList.add('denying');
        void decide.deny(item.id, note || undefined);
      };
      actions.appendChild(approveBtn);
      actions.appendChild(denyBtn);

      // F6 — editar: los fields se vuelven contenteditable
      if (item.fields?.length && decide.approveEdited) {
        const editBtn = el('button', 'edit', 'Editar') as HTMLButtonElement;
        editBtn.title = 'Corregir argumentos antes de aprobar — firmas exactamente lo editado';
        editBtn.onclick = () => {
          editingItems.add(item.id);
          render(currentItems);
        };
        actions.appendChild(editBtn);
      }

      // F1 — confiar 1h: grant para agent+kind (jamás external)
      if (decide.grant && item.riskClass !== 'external') {
        const grantBtn = el('button', 'grant', 'Confiar 1h') as HTMLButtonElement;
        grantBtn.title =
          'Aprobar este y autonomizar agent+kind por 1 hora — auditado y revocable por expiración';
        grantBtn.onclick = () => {
          card.classList.add('resolving');
          void decide.grant?.(item.id, 3_600_000);
        };
        actions.appendChild(grantBtn);
      }
    }
    card.appendChild(actions);

    tray.appendChild(card);
  }
}

function setConn(state: 'ok' | 'off' | 'idle'): void {
  const dot = document.getElementById('conn-dot');
  if (dot) dot.className = state === 'ok' ? '' : state;
}

const isDemo = new URLSearchParams(location.search).has('demo');

async function boot(): Promise<void> {
  if (isDemo) {
    document.body.classList.add('demo');
    setConn('ok');
    decide = {
      approve: (id) => console.log('demo approve', id),
      approveEdited: (id, args) => console.log('demo approveEdited', id, args),
      deny: (id, note) => console.log('demo deny', id, note),
      grant: (id, ms) => console.log('demo grant', id, ms),
      brake: (engage) => {
        console.log('demo brake', engage);
        return true;
      },
    };
    render(demoItems());
    return;
  }
  const { invoke } = await import('@tauri-apps/api/core');
  const { port, token } = await invoke<{ port: number; token: string }>('daemon_auth');
  const client = new IslandClient({
    baseUrl: `http://127.0.0.1:${port}`,
    token,
    onItems: render,
    onDisconnect: () => {
      setConn('off');
      const status = document.getElementById('conn-status');
      if (status) {
        status.textContent = 'daemon desconectado — reintentando…';
        status.className = 'visible error';
      }
    },
  });
  decide = client;
  void client.connect();
}

// F15 — wiring del freno: una sola vez, independiente del render
document.getElementById('brake-btn')?.addEventListener('click', () => {
  const next = !braking;
  void Promise.resolve(decide.brake?.(next)).then((ok) => {
    if (ok !== false) {
      braking = next;
      document.getElementById('island')?.classList.toggle('braking', braking);
      const btn = document.getElementById('brake-btn');
      if (btn) btn.textContent = braking ? 'freno ON' : 'freno';
    }
  });
});

void boot();
