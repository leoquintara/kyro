// main.ts — bandeja de la isla. Render genérico del envelope: kinds abiertos,
// la UI nunca hardcodea servicios (invariante 6). Todo se escapa como texto —
// el contenido viene de agentes y NO es confiable (threat model: injection
// visual — jamás innerHTML con contenido del agente).

import { invoke } from '@tauri-apps/api/core';
import { IslandClient } from './island-client';
import type { ActionableItem } from '@kyro/protocol';

const tray = document.getElementById('tray')!;
const empty = document.getElementById('empty')!;

function el(tag: string, className?: string, text?: string): HTMLElement {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text; // textContent siempre — nunca html
  return node;
}

function render(items: ActionableItem[]): void {
  tray.replaceChildren();
  const visible = items.filter((i) =>
    i.mode === 'approval' ? i.state === 'pending' : i.state === 'active',
  );
  empty.style.display = visible.length === 0 ? 'block' : 'none';

  for (const item of visible) {
    if (item.mode === 'notice') {
      tray.appendChild(el('div', 'notice-line', `· ${item.title}`));
      continue;
    }
    const card = el('div', 'item');
    const head = el('div', 'item-head');
    head.appendChild(el('span', 'kind', item.kind));
    head.appendChild(el('span', 'agent', `${item.origin.agent} · ${shortId(item.id)}`));
    card.appendChild(head);

    const fields = el('div', 'fields');
    for (const f of item.fields ?? []) {
      const line = el('div');
      line.appendChild(el('span', 'label', f.label));
      line.appendChild(document.createTextNode(f.value));
      fields.appendChild(line);
    }
    card.appendChild(fields);

    if (item.holdReason) card.appendChild(el('div', 'holdreason', item.holdReason));

    const actions = el('div', 'actions');
    const approveBtn = el('button', 'approve', 'Aprobar') as HTMLButtonElement;
    approveBtn.onclick = () => {
      void client.approve(item.id);
    };
    const denyBtn = el('button', 'deny', 'Denegar') as HTMLButtonElement;
    denyBtn.onclick = () => {
      const note = window.prompt('¿Por qué no? (llega al agente — opcional)') ?? '';
      void client.deny(item.id, note || undefined);
    };
    actions.appendChild(approveBtn);
    actions.appendChild(denyBtn);
    card.appendChild(actions);
    tray.appendChild(card);
  }
}

function shortId(id: string): string {
  return id.slice(0, 8);
}

// el token lo lee el shell Rust del archivo del daemon — el webview no tiene fs.
// los onclick referencian `client` por closure: solo existen botones cuando hay
// items, y solo hay items tras conectar — la asignación siempre precede al uso.
let client: IslandClient;

async function boot(): Promise<void> {
  const { port, token } = await invoke<{ port: number; token: string }>('daemon_auth');
  client = new IslandClient({
    baseUrl: `http://127.0.0.1:${port}`,
    token,
    onItems: render,
    onDisconnect: () => {
      empty.textContent = 'κῦρος — daemon desconectado, reintentando…';
      empty.style.display = 'block';
    },
  });
  void client.connect();
}

void boot();
