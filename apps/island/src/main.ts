// main.ts — bandeja de la isla. Render genérico del envelope: kinds abiertos,
// la UI nunca hardcodea servicios (invariante 6). Todo se escapa como texto —
// el contenido viene de agentes y NO es confiable (threat model: inyección
// visual — jamás innerHTML con contenido del agente).

import { IslandClient } from './island-client';
import { demoItems } from './demo';
import type { ActionableItem, ApprovalItem } from '@kyro/protocol';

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

// ---- estado de UI ----

interface DecideLike {
  addRule?: (
    pattern: string,
    riskClass: 'read' | 'reversible' | 'irreversible' | 'external',
  ) => unknown;
  approve: (id: string) => unknown;
  approveEdited?: (id: string, args: Record<string, unknown>) => unknown;
  deny: (id: string, note?: string) => unknown;
  grant?: (id: string, durationMs: number) => unknown;
  snooze?: (id: string, durationMs: number) => unknown;
  brake?: (engage: boolean) => unknown;
  agents?: () => Promise<Array<{ agent: string; lastSeen: number }>>;
}
let decide: DecideLike = { approve: () => undefined, deny: () => undefined };

const editingItems = new Set<string>();
const denyMenuFor = new Set<string>();
const snoozeMenuFor = new Set<string>();
const ruleMenuFor = new Set<string>();
let braking = false;
let currentItems: ActionableItem[] = [];

/// coerción de tipos en edición — editar no debe degradar el payload
function coerce(original: unknown, text: string): unknown {
  if (typeof original === 'number' && text.trim() !== '' && !isNaN(Number(text)))
    return Number(text);
  if (typeof original === 'boolean' && (text === 'true' || text === 'false'))
    return text === 'true';
  return text;
}

// ---- F5 — chips de feedback estructurado para denegación ----
const DENY_CHIPS = ['tono', 'timing', 'destinatario', 'contenido'] as const;
// ---- F3 — opciones de snooze ----
const SNOOZE_OPTIONS: Array<{ label: string; ms: number }> = [
  { label: '15m', ms: 900_000 },
  { label: '1h', ms: 3_600_000 },
  { label: '4h', ms: 14_400_000 },
];

// ---------- humores del guardian ----------
// el personaje expresa QUE TIPO de trabajo fluye por la membrana — no solo
// cuanto. lectura, escritura, analisis, accion critica: cada actividad tiene
// su lenguaje corporal. la firma Mochi llevada a su consecuencia: la isla no
// solo muestra bandejas, el guardian las habita.
type GuardianMood = 'calma' | 'lectura' | 'analisis' | 'escritura' | 'accion';

function deriveMood(visible: ActionableItem[]): GuardianMood {
  const approvals = visible.filter(
    (i): i is ApprovalItem => i.mode === 'approval' && i.state === 'pending',
  );
  if (approvals.length === 0) return 'calma';
  const classes = approvals.map((a) => a.riskClass ?? 'read');
  // external presente — algo quiere salir del perimetro: maxima alerta
  if (classes.includes('external')) return 'accion';
  // escritura destructiva o modificacion — concentracion de cirujano
  if (classes.includes('irreversible') || classes.includes('reversible')) {
    // rafaga grande del mismo trabajo — el agente analiza/procesa en volumen
    return approvals.length >= 3 ? 'analisis' : 'escritura';
  }
  // solo lecturas — el guardian lee contigo, ritmo de escaneo
  const mood = approvals.length >= 3 ? 'analisis' : 'lectura';
  // estados mentales por composicion: mucho volumen = pensando profundo;
  // clases ausentes (sin clasificar) = duda — lo incierto lo inhabilita
  if (!currentEmotion) {
    if (approvals.length >= 4) setEmotion('pensando', 4000);
    else if (approvals.some((a) => !a.riskClass)) setEmotion('duda', 4000);
  }
  return mood;
}

let currentMood: GuardianMood = 'calma';
function applyMood(mood: GuardianMood): void {
  if (mood === currentMood) return;
  currentMood = mood;
  const avatar = document.getElementById('avatar');
  if (!avatar) return;
  avatar.classList.remove('mood-calma', 'mood-lectura', 'mood-analisis', 'mood-escritura', 'mood-accion');
  avatar.classList.add('mood-' + mood);
}

// el parpadeo modula por humor: concentrado parpadea menos, alerta mas
function moodBlinkFactor(): number {
  switch (currentMood) {
    case 'escritura': return 1.6;  // cirujano — no pestanea
    case 'accion': return 0.55;    // alerta — parpadeo rapido y nervioso
    case 'analisis': return 1.25;
    case 'lectura': return 1.1;
    default: return 1;
  }
}


// ---------- emociones del guardian ----------
// modelo circumplex (russell): emocion = valencia x activacion. el sistema
// de humores expresa ACTIVIDAD; las emociones expresan la RELACION del
// guardian con lo que ocurre — apruebas mucho y se entusiasma, deniegas
// seguido y se frustra, lo incierto lo pone en duda. decaen solas: la
// emocion es un estado, no un rasgo — vuelve a la base en segundos.
type GuardianEmotion = 'entusiasmo' | 'frustracion' | 'enojo' | 'pensando' | 'duda' | null;
let currentEmotion: GuardianEmotion = null;
let emoTimer = 0;
let recentDenials = 0;
let lastDenyAt = 0;

function setEmotion(emo: GuardianEmotion, ttlMs = 3500): void {
  const avatar = document.getElementById('avatar');
  if (!avatar) return;
  avatar.classList.remove('emo-entusiasmo', 'emo-frustracion', 'emo-enojo', 'emo-pensando', 'emo-duda');
  currentEmotion = emo;
  if (emo) avatar.classList.add('emo-' + emo);
  if (emoTimer) clearTimeout(emoTimer);
  if (emo) {
    emoTimer = window.setTimeout(() => {
      avatar.classList.remove('emo-entusiasmo', 'emo-frustracion', 'emo-enojo', 'emo-pensando', 'emo-duda');
      currentEmotion = null;
    }, ttlMs);
  }
}

// hooks emocionales en las decisiones — aprobar alegra, denegar frustra,
// denegar seguido ENOJA (el guardian quiere resolver, no archivar)
function emoteOnApprove(): void {
  setEmotion('entusiasmo', 2600);
}
function emoteOnDeny(): void {
  const now = Date.now();
  recentDenials = now - lastDenyAt < 30000 ? recentDenials + 1 : 1;
  lastDenyAt = now;
  if (recentDenials >= 3) setEmotion('enojo', 5000);
  else setEmotion('frustracion', 3800);
}

let render = function (items: ActionableItem[]): void {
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
  applyMood(deriveMood(visible));

  // F4 — burst grouping: 2+ pendientes del mismo agente se agrupan bajo
  // un header de sesión con acciones de lote. La bandeja muestra propósitos.
  const approvals = visible.filter((i): i is ApprovalItem => i.mode === 'approval');
  const notices = visible.filter((i) => i.mode === 'notice');
  const byAgent = new Map<string, ApprovalItem[]>();
  for (const a of approvals) {
    const list = byAgent.get(a.origin.agent) ?? [];
    list.push(a);
    byAgent.set(a.origin.agent, list);
  }

  for (const [agent, group] of byAgent) {
    if (group.length >= 2) {
      renderGroup(tray, agent, group);
    } else {
      for (const item of group) renderCard(tray, item);
    }
  }
  for (const notice of notices) {
    const line = el('div', 'notice-line', notice.title);
    const meta = el('span', 'nmeta', relTime(notice.createdAt));
    line.appendChild(meta);
    tray.appendChild(line);
  }
}

/// F4/F2 — header de grupo burst con decisiones en lote
function renderGroup(tray: HTMLElement, agent: string, group: ApprovalItem[]): void {
  const wrap = el('div', 'burst-group');
  const head = el('div', 'burst-head');
  head.appendChild(el('span', 'burst-agent', agent));
  head.appendChild(el('span', 'burst-count', `${group.length} pendientes`));

  const batchApprove = el('button', 'approve xs', `Aprobar ${group.length}`) as HTMLButtonElement;
  batchApprove.title =
    'Decisión en lote — cada item se verifica individualmente (exactly-once por item)';
  batchApprove.onclick = () => {
    for (const item of group) void decide.approve(item.id); emoteOnApprove();
  };
  const batchDeny = el('button', 'deny xs', 'Denegar') as HTMLButtonElement;
  batchDeny.onclick = () => {
    const note = window.prompt('¿Por qué no? (llega al agente — opcional)') ?? '';
    for (const item of group) void decide.deny(item.id, note || undefined); emoteOnDeny();
  };
  head.appendChild(batchApprove);
  head.appendChild(batchDeny);
  wrap.appendChild(head);
  for (const item of group) renderCard(wrap, item);
  tray.appendChild(wrap);
}

function renderCard(parent: HTMLElement, item: ApprovalItem): void {
  const card = el('div', 'item');
  // F9 — risk heat: el borde cuenta la clase antes que el texto
  if (item.riskClass) card.classList.add(`risk-${item.riskClass}`);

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
        val.dataset.key = f.key ?? f.label;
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
    const approveEditedBtn = el('button', 'approve-edited', 'Aprobar edición') as HTMLButtonElement;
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
  } else if (denyMenuFor.has(item.id)) {
    // F5 — chips de feedback estructurado: la denegación enseña al agente
    for (const chip of DENY_CHIPS) {
      const chipBtn = el('button', 'chip', chip) as HTMLButtonElement;
      chipBtn.onclick = () => {
        denyMenuFor.delete(item.id);
        card.classList.add('denying');
        void decide.deny(item.id, chip);
      };
      actions.appendChild(chipBtn);
    }
    const customBtn = el('button', 'chip ghost', 'otro…') as HTMLButtonElement;
    customBtn.onclick = () => {
      const note = window.prompt('¿Por qué no? (llega al agente)') ?? '';
      denyMenuFor.delete(item.id);
      if (note) {
        card.classList.add('denying');
        void decide.deny(item.id, note);
      } else {
        render(currentItems);
      }
    };
    const cancelChip = el('button', 'chip ghost', '×') as HTMLButtonElement;
    cancelChip.onclick = () => {
      denyMenuFor.delete(item.id);
      render(currentItems);
    };
    actions.appendChild(customBtn);
    actions.appendChild(cancelChip);
  } else if (snoozeMenuFor.has(item.id)) {
    // F3 — opciones de posposición
    for (const opt of SNOOZE_OPTIONS) {
      const optBtn = el('button', 'chip', opt.label) as HTMLButtonElement;
      optBtn.onclick = () => {
        snoozeMenuFor.delete(item.id);
        card.classList.add('resolving');
        void decide.snooze?.(item.id, opt.ms);
      };
      actions.appendChild(optBtn);
    }
    const cancelSnooze = el('button', 'chip ghost', '×') as HTMLButtonElement;
    cancelSnooze.onclick = () => {
      snoozeMenuFor.delete(item.id);
      render(currentItems);
    };
    actions.appendChild(cancelSnooze);
  } else if (ruleMenuFor.has(item.id)) {
    // F11 — la política aprende desde la card: la clase elegida se persiste
    // en el config vía POST /rules. Futuras interceptaciones de esta tool se
    // clasifican con la palabra del usuario (floor: external jamás baja).
    const pattern = `${item.origin.server}/${item.origin.tool}`;
    const CLASSES: Array<{ cls: 'read' | 'reversible' | 'irreversible'; hint: string }> = [
      { cls: 'read', hint: 'solo lectura — pasa siempre' },
      { cls: 'reversible', hint: 'ejecutable — notice de transparencia' },
      { cls: 'irreversible', hint: 'siempre retener' },
    ];
    for (const { cls, hint } of CLASSES) {
      const clsBtn = el('button', `chip rule-${cls}`, cls) as HTMLButtonElement;
      clsBtn.title = `${hint} — regla para ${pattern}`;
      clsBtn.onclick = () => {
        ruleMenuFor.delete(item.id);
        void decide.addRule?.(pattern, cls);
        render(currentItems);
      };
      actions.appendChild(clsBtn);
    }
    const cancelRule = el('button', 'chip ghost', '×') as HTMLButtonElement;
    cancelRule.onclick = () => {
      ruleMenuFor.delete(item.id);
      render(currentItems);
    };
    actions.appendChild(cancelRule);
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
      denyMenuFor.add(item.id);
      render(currentItems);
    };
    actions.appendChild(approveBtn);
    actions.appendChild(denyBtn);

    if (decide.snooze) {
      const snoozeBtn = el('button', 'edit', 'Zzz') as HTMLButtonElement;
      snoozeBtn.title = 'Posponer — vuelve a aparecer más tarde';
      snoozeBtn.onclick = () => {
        snoozeMenuFor.add(item.id);
        render(currentItems);
      };
      actions.appendChild(snoozeBtn);
    }

    if (item.fields?.length && decide.approveEdited) {
      const editBtn = el('button', 'edit', 'Editar') as HTMLButtonElement;
      editBtn.title = 'Corregir argumentos antes de aprobar — firmas exactamente lo editado';
      editBtn.onclick = () => {
        editingItems.add(item.id);
        render(currentItems);
      };
      actions.appendChild(editBtn);
    }

    if (decide.addRule) {
      const ruleBtn = el('button', 'edit', 'Regla') as HTMLButtonElement;
      ruleBtn.title = 'Clasificar esta tool — la membrana aprende tu criterio y lo persiste';
      ruleBtn.onclick = () => {
        ruleMenuFor.add(item.id);
        render(currentItems);
      };
      actions.appendChild(ruleBtn);
    }

    if (decide.grant && item.riskClass !== 'external') {
      const grantBtn = el('button', 'grant', 'Confiar 1h') as HTMLButtonElement;
      grantBtn.title = 'Aprobar este y autonomizar agent+kind por 1 hora — auditado, expira solo';
      grantBtn.onclick = () => {
        card.classList.add('resolving');
        void decide.grant?.(item.id, 3_600_000);
      };
      actions.appendChild(grantBtn);
    }
  }
  card.appendChild(actions);
  parent.appendChild(card);
}

function setConn(state: 'ok' | 'off' | 'idle'): void {
  const dot = document.getElementById('conn-dot');
  if (dot) dot.className = state === 'ok' ? '' : state;
}

const isDemo = new URLSearchParams(location.search).has('demo');

// F13 — presencia: dots de agentes activos en la cabecera
function afterRenderHook(): void {
  evalDormant();
}

async function refreshPresence(): Promise<void> {
  if (!decide.agents) return;
  const agents = await decide.agents();
  const holder = document.getElementById('presence');
  if (!holder) return;
  holder.replaceChildren();
  const activeMs = 10 * 60 * 1000;
  for (const a of agents.slice(0, 6)) {
    const active = Date.now() - a.lastSeen < activeMs;
    const dot = el('span', `presence-dot${active ? ' active' : ''}`, a.agent.slice(0, 2));
    (dot as HTMLElement).title = `${a.agent} — ${relTime(a.lastSeen)}`;
    holder.appendChild(dot);
  }
}

async function boot(): Promise<void> {
  if (isDemo) {
    document.body.classList.add('demo');
    setConn('ok');
    decide = {
      addRule: (pattern, cls) => console.log('demo addRule', pattern, cls),
      approve: (id) => console.log('demo approve', id),
      approveEdited: (id, args) => console.log('demo approveEdited', id, args),
      deny: (id, note) => console.log('demo deny', id, note),
      grant: (id, ms) => console.log('demo grant', id, ms),
      snooze: (id, ms) => console.log('demo snooze', id, ms),
      brake: (engage) => {
        console.log('demo brake', engage);
        return true;
      },
      agents: () =>
        Promise.resolve([
          { agent: 'openclaw', lastSeen: Date.now() - 30_000 },
          { agent: 'devin', lastSeen: Date.now() - 400_000 },
        ]),
    };
    render(demoItems());
    void refreshPresence();
    return;
  }
  const { invoke } = await import('@tauri-apps/api/core');
  tauriInvoke = invoke as InvokeFn;
  const { port, token } = await invoke<{ port: number; token: string }>('daemon_auth');
  const client = new IslandClient({
    baseUrl: `http://127.0.0.1:${port}`,
    token,
    onItems: render,
    onDisconnect: (error) => {
      setConn('off');
      const status = document.getElementById('conn-status');
      if (status) {
        status.textContent = 'daemon desconectado' + (error ? ' — ' + error : ' — reintentando');
        status.className = 'visible error';
      }
    },
  });
  decide = client;
  if (!isConfigWindow) {
    // la ventana de config es administracion local: sin SSE, sin sondeo de
    // presencia — cero red, cero consumo permanente
    void client.connect();
    void refreshPresence();
    setInterval(() => void refreshPresence(), 30_000);
  }
}

// ---------- minimizado automático ----------
// ON por defecto (el usuario lo pidió como opción — toggle en cabecera).
// Colapsa a avatar-pill cuando no hay pendientes y el mouse no está encima;
// expande al entrar el mouse o al llegar items. La isla ocupa atención
// solo cuando tiene algo que decir — calma por defecto llevada a la forma.
let autoMini = (() => {
  try {
    const saved = localStorage.getItem('kyro-automini');
    return saved === null ? true : saved === 'true';
  } catch {
    return true;
  }
})();
let minimized = false;
let miniTimer: ReturnType<typeof setTimeout> | null = null;
let hovering = false;

function evalDormant(): void {
  const island = document.getElementById('island');
  if (!island) return;
  const minimized = island.classList.contains('minimized');
  const pendientes = document.getElementById('tray')?.childElementCount ?? 0;
  // dormida = minimizada, sin pendientes y sin mouse encima — consumo cero:
  // ni un frame de animacion, ni un sondeo, ni un parpadeo. despierta con
  // hover, con un item nuevo o al expandirse
  island.classList.toggle('dormant', minimized && pendientes === 0 && !hovering);
}

function applyMini(state: boolean): void {
  minimized = state;
  document.getElementById('island')?.classList.toggle('minimized', state);
  evalDormant();
}

let evalMini = function (): void {
  if (miniTimer) clearTimeout(miniTimer);
  const hasPending = currentItems.some((i) =>
    i.mode === 'approval' ? i.state === 'pending' : i.state === 'active',
  );
  if (!autoMini || hasPending || hovering) {
    applyMini(false);
    return;
  }
  // idle sin pendientes — colapsar tras un respiro (no instantáneo: el
  // parpadeo de colapso inmediato es ruido visual en sí mismo)
  miniTimer = setTimeout(() => {
    if (autoMini && !hovering) applyMini(true);
  }, 2500);
}

// reevaluar en cada render — la llegada de items expande sola
const origRender = render;
render = function (items: ActionableItem[]): void {
  origRender(items);
  evalMini();
  scheduleSync();
};

const islandEl = document.getElementById('island');
islandEl?.addEventListener('mouseenter', () => {
  hovering = true;
  applyMini(false);
  evalDormant();
});
islandEl?.addEventListener('mouseleave', () => {
  hovering = false;
  evalMini();
  evalDormant();
});

document.getElementById('mini-btn')?.addEventListener('click', () => {
  autoMini = !autoMini;
  const btn = document.getElementById('mini-btn');
  if (btn) {
    btn.classList.toggle('off', !autoMini);
  }
  evalMini();
});

// ---------- window = contenido ----------
// la ventana transparente es un rectángulo que captura clicks aunque el
// contenido visual sea una pill chica — la capa invisible bloqueaba todo
// lo que había debajo. La cura real: la ventana OS ES del tamaño visible.
type InvokeFn = (cmd: string, args: Record<string, unknown>) => Promise<unknown>;
let tauriInvoke: InvokeFn | null = null;
let resizeTimer: ReturnType<typeof setTimeout> | null = null;

function syncWindowSize(): void {
  if (!tauriInvoke) return;
  const island = document.getElementById('island');
  if (!island) return;
  // margen para el glow/sombra — sin él el drop-shadow queda cortado
  const w = Math.ceil(island.offsetWidth) + 24;
  const h = Math.ceil(island.offsetHeight) + 24;
  void tauriInvoke('resize_island', { width: w, height: h }).catch(() => undefined);
}

function scheduleSync(): void {
  if (resizeTimer) clearTimeout(resizeTimer);
  syncWindowSize(); // pasada inmediata — aproximada durante la transición
  // pasada final post-transición (las curvas spring duran ~550ms)
  resizeTimer = setTimeout(syncWindowSize, 620);
}

// enganchar en los puntos de cambio de tamaño: render y mini
const origEvalMini = evalMini;
evalMini = function (): void {
  origEvalMini();
  scheduleSync();
};

// ---------- vida del avatar ----------
// respiración idle, parpadeo orgánico (intervalo irregular — el parpadeo
// metronómico delata lo mecánico), pupilas que siguen el cursor por la
// pantalla. La firma Mochi: el personaje ES la interfaz.
(function avatarLife(): void {
  const pupils = document.querySelectorAll<SVGElement>('#avatar .pupil');
  const eyes = document.querySelectorAll<SVGGElement>('#avatar .eye');
  if (!pupils.length) return;

  // los ojos siguen el cursor moviendo el GRUPO eye con transform — agnóstico
  // total de la forma interna (circle, rect, path): el avatar puede evolucionar
  // rAF throttle: mousemove dispara hasta 125hz y cada evento tocaba estilo —
  // jank garantizado. ahora el evento solo registra; un frame aplica una vez
  // seguimiento con inercia — el objetivo lo fija el evento, la pupila
  // interpola hacia el con lag organico. la convergencia se auto-detiene:
  // cursor quieto = cero frames consumidos, la regla global por construccion
  let targetX = 0;
  let targetY = 0;
  let curX = 0;
  let curY = 0;
  let lerpId = 0;
  function paintEyes(): void {
    eyes.forEach((g) => {
      g.style.transform = `translate(${curX * 1.1}px, ${curY * 0.8}px)`;
    });
  }
  function lerpTick(): void {
    curX += (targetX - curX) * 0.16;
    curY += (targetY - curY) * 0.16;
    paintEyes();
    if (Math.abs(targetX - curX) + Math.abs(targetY - curY) > 0.012) {
      lerpId = requestAnimationFrame(lerpTick);
    } else {
      lerpId = 0;
      curX = targetX;
      curY = targetY;
      paintEyes();
    }
  }
  function wakeLerp(): void {
    if (!lerpId) lerpId = requestAnimationFrame(lerpTick);
  }
  // fuente primaria: tracking nativo global — el cursor en cualquier parte
  // del escritorio, emitido por rust. coords window-relative del evento
  // el runtime de tauri 2 NO inyecta window.__TAURI__ salvo flag — el patron
  // correcto es el mismo del invoke: dynamic import del paquete npm
  // guard: solo en runtime tauri real — internals existe solo en la ventana
  // nativa, en browser el import resolveria pero listen jamas dispararia
  let nativeTracking = false;
  const hasTauriRuntime = '__TAURI_INTERNALS__' in window;
  if (hasTauriRuntime) import('@tauri-apps/api/event')
    .then((mod) => {
      nativeTracking = true;
      void mod.listen<[number, number]>('guardian-cursor', (e) => {
        const cx = window.innerWidth / 2;
        const cy = window.innerHeight / 2;
        targetX = Math.max(-1, Math.min(1, (e.payload[0] - cx) / 480));
        targetY = Math.max(-1, Math.min(1, (e.payload[1] - cy) / 380));
        wakeLerp();
      });
    })
    .catch(() => {
      // browser/demo sin runtime — queda el fallback mousemove
    });
  // fallback browser/demo: mousemove clasico dentro de la ventana
  document.addEventListener('mousemove', (e) => {
    if (nativeTracking) return; // en la ventana nativa manda el tracking global
    const cx = window.innerWidth / 2;
    const cy = 40;
    targetX = Math.max(-1, Math.min(1, (e.clientX - cx) / (window.innerWidth / 2)));
    targetY = Math.max(-1, Math.min(1, (e.clientY - cy) / 500));
    wakeLerp();
  });

  // parpadeo orgánico — 2.2 a 6.5s entre parpadeos, doble parpadeo ocasional
  function blink(): void {
    // dormido: ni un frame — el timer reagenda igual (despreciable), la animación no
    if (!document.getElementById('island')?.classList.contains('dormant')) {
      eyes.forEach((e) => e.classList.add('blink'));
      setTimeout(() => eyes.forEach((e) => e.classList.remove('blink')), 140);
      if (Math.random() < 0.18) {
        setTimeout(() => {
          eyes.forEach((e) => e.classList.add('blink'));
          setTimeout(() => eyes.forEach((e) => e.classList.remove('blink')), 140);
        }, 260);
      }
    }
    setTimeout(blink, (2200 + Math.random() * 4300) * (avatarCfg.blinkRate || 1) * moodBlinkFactor());
  }
  setTimeout(blink, 1500 + Math.random() * 2000);
})();

// F15 — wiring del freno: una sola vez, independiente del render
document.getElementById('brake-btn')?.addEventListener('click', () => {
  const next = !braking;
  void Promise.resolve(decide.brake?.(next)).then((ok) => {
    if (ok !== false) {
      braking = next;
      document.getElementById('island')?.classList.toggle('braking', braking);
      const btn = document.getElementById('brake-btn');
      if (btn) btn.classList.toggle('braking-on', braking);
    }
  });
});


// ---------- navegacion de vistas — la barra de accesos ----------
function showView(name: 'tray' | 'config'): void {
  const tray = document.getElementById('view-tray');
  const cfg = document.getElementById('view-config');
  if (tray) tray.hidden = name !== 'tray';
  if (cfg) cfg.hidden = name !== 'config';
  document.getElementById('nav-tray')?.classList.toggle('active', name === 'tray');
  document.getElementById('nav-config')?.classList.toggle('active', name === 'config');
}
document.getElementById('nav-tray')?.addEventListener('click', () => showView('tray'));

// la configuracion es una VENTANA NATIVA separada — la isla es para juzgar,
// no para administrar. el modo ?config renderiza solo el panel en la ventana nueva
const isConfigWindow =
  new URLSearchParams(window.location.search).has('config') ||
  document.body.classList.contains('config-window');
if (isConfigWindow) {
  document.body.classList.add('config-window');
  document.getElementById('view-config')?.removeAttribute('hidden');
}
document.getElementById('nav-config')?.addEventListener('click', () => {
  if (isConfigWindow) return;
  import('@tauri-apps/api/core')
    .then(({ invoke }) => invoke('show_config_window'))
    .catch(() => showView('config')); // fuera de tauri (demo) — fallback inline
});

// ---------- personalizacion del guardian — el guardian es tuyo ----------
interface AvatarConfig {
  bodyHi: string;
  bodyLo: string;
  eyeColor: string;
  eyeSize: number;
  eyeGap: number;
  roundness: number;
  pupilShape: number;
  eyeShape: 'round' | 'square' | 'capsule';
  bodyShape: 'squircle' | 'square' | 'circle' | 'capsule' | 'oval';
  blinkRate: number;
  glow: number;
  avatarSize: number;
}
const AVATAR_DEFAULTS: AvatarConfig = {
  bodyHi: '#232c3e',
  bodyLo: '#141b29',
  eyeColor: '#f4f7fb',
  eyeSize: 2.5,
  eyeGap: 8.8,
  roundness: 7.4,
  pupilShape: 1,
  eyeShape: 'round' as const,
  bodyShape: 'squircle' as const,
  blinkRate: 1,
  glow: 0.6,
  avatarSize: 72,
};

function applyAvatarConfig(cfg: AvatarConfig): void {
  document.getElementById('skin-hi')?.setAttribute('stop-color', cfg.bodyHi);
  document.getElementById('skin-lo')?.setAttribute('stop-color', cfg.bodyLo);
  // geometria del cuerpo — la base del caracter. rect cubre las formas
  // angulares (rx modula), ellipse el huevo organico. squircle respeta el
  // slider de redondez; las demas fijan su proporcion canonica
  const bodyRect = document.querySelector('#avatar .skin-rect');
  const bodyOval = document.querySelector('#avatar .skin-oval');
  if (bodyRect && bodyOval) {
    const oval = cfg.bodyShape === 'oval';
    bodyRect.setAttribute('display', oval ? 'none' : 'inline');
    bodyOval.setAttribute('display', oval ? 'inline' : 'none');
    if (!oval) {
      const dims: Record<string, [number, number, number, number, number]> = {
        // x, y, width, height, rx
        squircle: [4.4, 4.2, 23.2, 24.4, cfg.roundness],
        square: [4.4, 4.2, 23.2, 24.4, 1.2],
        circle: [4.6, 4.6, 22.8, 22.8, 11.4],
        capsule: [5.6, 3.8, 20.8, 24.8, 10.4],
      };
      const d = dims[cfg.bodyShape] ?? dims['squircle']!;
      bodyRect.setAttribute('x', String(d[0]));
      bodyRect.setAttribute('y', String(d[1]));
      bodyRect.setAttribute('width', String(d[2]));
      bodyRect.setAttribute('height', String(d[3]));
      bodyRect.setAttribute('rx', String(d[4]));
    }
  }
  // separacion simetrica desde el centro del viewbox (x=16)
  const cxL = 16 - cfg.eyeGap / 2;
  const cxR = 16 + cfg.eyeGap / 2;
  // geometria dual: cada ojo lleva ellipse y rect — el tipo activo se alterna.
  // round = ellipse libre; square = rect de esquinas duras; capsule = estadio vertical
  const w = cfg.eyeSize * 2;
  const hgt = cfg.eyeSize * 2 * cfg.pupilShape;
  const corner = cfg.eyeShape === 'capsule' ? Math.min(w, hgt) / 2 : 0.6;
  for (const eye of ['eye-l', 'eye-r']) {
    const cx = eye === 'eye-l' ? cxL : cxR;
    const ell = document.querySelector('#' + eye + ' .pupil-round');
    const geo = document.querySelector('#' + eye + ' .pupil-geo');
    if (!ell || !geo) continue;
    const round = cfg.eyeShape === 'round';
    ell.setAttribute('display', round ? 'inline' : 'none');
    geo.setAttribute('display', round ? 'none' : 'inline');
    ell.setAttribute('cx', String(cx));
    ell.setAttribute('rx', String(cfg.eyeSize));
    // forma de ojos: ry escala contra rx — 1 redondo, <1 entrecerrados, >1 asombrados
    ell.setAttribute('ry', String(cfg.eyeSize * cfg.pupilShape));
    ell.setAttribute('fill', cfg.eyeColor);
    geo.setAttribute('x', String(cx - w / 2));
    geo.setAttribute('y', String(15 - hgt / 2));
    geo.setAttribute('width', String(w));
    geo.setAttribute('height', String(hgt));
    geo.setAttribute('rx', String(corner));
    geo.setAttribute('fill', cfg.eyeColor);
    // las cejas siguen la separacion configurada — van con las pupilas
    const brow = document.querySelector('#' + eye + ' .brow');
    if (brow) {
      brow.setAttribute('x', String(cx - 2.2));
      brow.setAttribute('fill', cfg.eyeColor);
    }
  }
  // resplandor: el aura del guardian toma el color de sus ojos — la luz
  // que emite un personaje es la luz con que mira
  const avatar = document.getElementById('avatar');
  if (avatar) {
    const g = cfg.glow;
    const alphaHex = Math.round(g * 110).toString(16).padStart(2, '0');
    avatar.style.filter = g > 0.01
      ? 'drop-shadow(0 0 ' + (6 + g * 10).toFixed(1) + 'px ' + cfg.eyeColor + alphaHex + ')'
      : 'none';
    // tamano del guardian en la isla — el personaje respira a tu escala
    if (!document.body.classList.contains('config-window')) {
      avatar.style.width = cfg.avatarSize + 'px';
      avatar.style.height = cfg.avatarSize + 'px';
    }
  }
}

function loadAvatarConfig(): AvatarConfig {
  try {
    const raw = localStorage.getItem('kyro-avatar');
    if (raw) return { ...AVATAR_DEFAULTS, ...(JSON.parse(raw) as Partial<AvatarConfig>) };
  } catch {
    // config corrupta — defaults
  }
  return { ...AVATAR_DEFAULTS };
}

function broadcastCfgChanged(): void {
  if (!('__TAURI_INTERNALS__' in window)) return;
  import('@tauri-apps/api/event')
    .then((m) => void m.emit('kyro-cfg-changed', {}))
    .catch(() => undefined);
}
function saveAvatarConfig(cfg: AvatarConfig): void {
  try {
    localStorage.setItem('kyro-avatar', JSON.stringify(cfg));
    broadcastCfgChanged();
  } catch {
    // storage bloqueado — la personalizacion vive en sesion
  }
}

const avatarCfg = loadAvatarConfig();
applyAvatarConfig(avatarCfg);

// sincronizacion en vivo: la ventana de config emite al guardar y la isla
// re-lee y re-aplica — los cambios se reflejan sin reiniciar nada
if (!document.body.classList.contains('config-window') && '__TAURI_INTERNALS__' in window) {
  import('@tauri-apps/api/event')
    .then((m) =>
      void m.listen('kyro-cfg-changed', () => {
        const fresh = loadAvatarConfig();
        Object.assign(avatarCfg, fresh);
        applyAvatarConfig(avatarCfg);
      }),
    )
    .catch(() => undefined);
}

document.querySelectorAll('#cfg-body .swatch').forEach((el) => {
  el.addEventListener('click', () => {
    avatarCfg.bodyHi = el.getAttribute('data-hi') ?? avatarCfg.bodyHi;
    avatarCfg.bodyLo = el.getAttribute('data-lo') ?? avatarCfg.bodyLo;
    document.querySelectorAll('#cfg-body .swatch').forEach((s) => s.classList.remove('active'));
    el.classList.add('active');
    applyAvatarConfig(avatarCfg);
    saveAvatarConfig(avatarCfg);
  });
});
document.querySelectorAll('#cfg-eyes .swatch').forEach((el) => {
  el.addEventListener('click', () => {
    avatarCfg.eyeColor = el.getAttribute('data-color') ?? avatarCfg.eyeColor;
    document.querySelectorAll('#cfg-eyes .swatch').forEach((s) => s.classList.remove('active'));
    el.classList.add('active');
    applyAvatarConfig(avatarCfg);
    saveAvatarConfig(avatarCfg);
  });
});

function wireSlider(id: string, key: 'eyeSize' | 'eyeGap' | 'roundness' | 'pupilShape' | 'blinkRate' | 'glow' | 'avatarSize'): void {
  const input = document.getElementById(id) as HTMLInputElement | null;
  if (!input) return;
  input.value = String(avatarCfg[key]);
  input.addEventListener('input', () => {
    avatarCfg[key] = parseFloat(input.value);
    applyAvatarConfig(avatarCfg);
    saveAvatarConfig(avatarCfg);
  });
}
// intensidad del vidrio — alpha del tinte sobre el blur nativo de windows
function applyGlass(alpha: number): void {
  document.getElementById('island')?.style.setProperty('--glass-alpha', String(alpha));
}
const glassInput = document.getElementById('cfg-glass') as HTMLInputElement | null;
let glassAlpha = 0.34;
try {
  const raw = localStorage.getItem('kyro-glass');
  if (raw) glassAlpha = parseFloat(raw);
} catch { /* sin storage — default */ }
applyGlass(glassAlpha);
if (glassInput) {
  glassInput.value = String(glassAlpha);
  glassInput.addEventListener('input', () => {
    glassAlpha = parseFloat(glassInput.value);
    applyGlass(glassAlpha);
    try { localStorage.setItem('kyro-glass', String(glassAlpha)); } catch { /* sesion */ }
  });
}

// aire del glow — padding interno que da espacio al resplandor
function applyGlowRoom(px: number): void {
  document.getElementById('island')?.style.setProperty('--glow-room', px + 'px');
}
const glowRoomInput = document.getElementById('cfg-glow-room') as HTMLInputElement | null;
let glowRoom = 10;
try {
  const raw = localStorage.getItem('kyro-glow-room');
  if (raw) glowRoom = parseFloat(raw);
} catch { /* default */ }
applyGlowRoom(glowRoom);
if (glowRoomInput) {
  glowRoomInput.value = String(glowRoom);
  glowRoomInput.addEventListener('input', () => {
    glowRoom = parseFloat(glowRoomInput.value);
    applyGlowRoom(glowRoom);
    try { localStorage.setItem('kyro-glow-room', String(glowRoom)); } catch { /* sesion */ }
  });
}

wireSlider('cfg-eye-size', 'eyeSize');
wireSlider('cfg-eye-gap', 'eyeGap');
wireSlider('cfg-roundness', 'roundness');
wireSlider('cfg-pupil-shape', 'pupilShape');
wireSlider('cfg-blink-rate', 'blinkRate');
wireSlider('cfg-glow', 'glow');
wireSlider('cfg-avatar-size', 'avatarSize');

// geometria del cuerpo — squircle, cuadrado, circulo, capsula, huevo
document.querySelectorAll('#cfg-body-shape .shape-swatch').forEach((el) => {
  el.addEventListener('click', () => {
    const shape = el.getAttribute('data-bshape');
    if (shape === 'squircle' || shape === 'square' || shape === 'circle' || shape === 'capsule' || shape === 'oval') {
      avatarCfg.bodyShape = shape;
      document.querySelectorAll('#cfg-body-shape .shape-swatch').forEach((s) => s.classList.remove('active'));
      el.classList.add('active');
      applyAvatarConfig(avatarCfg);
      saveAvatarConfig(avatarCfg);
    }
  });
});

// geometria de ojos — redondo, cuadrado, cilindro: el caracter cambia de base
document.querySelectorAll('#cfg-eye-shape .shape-swatch').forEach((el) => {
  el.addEventListener('click', () => {
    const shape = el.getAttribute('data-shape');
    if (shape === 'round' || shape === 'square' || shape === 'capsule') {
      avatarCfg.eyeShape = shape;
      document.querySelectorAll('#cfg-eye-shape .shape-swatch').forEach((s) => s.classList.remove('active'));
      el.classList.add('active');
      applyAvatarConfig(avatarCfg);
      saveAvatarConfig(avatarCfg);
    }
  });
});

// tono libre — color pickers nativos: el cuerpo deriva su sombra automaticamente
// (lo = hi oscurecido 35%, el gradiente siempre coherente sin pensar en pares)
function darken(hex: string, f: number): string {
  const n = parseInt(hex.slice(1), 16);
  const ch = (v: number) => Math.round(v * f).toString(16).padStart(2, '0');
  return '#' + ch((n >> 16) & 255) + ch((n >> 8) & 255) + ch(n & 255);
}
const bodyCustom = document.getElementById('cfg-body-custom') as HTMLInputElement | null;
if (bodyCustom) {
  bodyCustom.value = avatarCfg.bodyHi;
  bodyCustom.addEventListener('input', () => {
    avatarCfg.bodyHi = bodyCustom.value;
    avatarCfg.bodyLo = darken(bodyCustom.value, 0.62);
    document.querySelectorAll('#cfg-body .swatch').forEach((s) => s.classList.remove('active'));
    applyAvatarConfig(avatarCfg);
    saveAvatarConfig(avatarCfg);
  });
}
const eyeCustom = document.getElementById('cfg-eye-custom') as HTMLInputElement | null;
if (eyeCustom) {
  eyeCustom.value = avatarCfg.eyeColor;
  eyeCustom.addEventListener('input', () => {
    avatarCfg.eyeColor = eyeCustom.value;
    document.querySelectorAll('#cfg-eyes .swatch').forEach((s) => s.classList.remove('active'));
    applyAvatarConfig(avatarCfg);
    saveAvatarConfig(avatarCfg);
  });
}

void boot();
