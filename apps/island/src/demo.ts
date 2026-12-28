// demo.ts — fixtures realistas para revisión de diseño (?demo en la URL).
// Mismos shapes que produciría el engine: payload-derived fields, fingerprint real.

import type { ApprovalItem, NoticeItem } from '@kyro/protocol';

// fingerprint simbólico — en producción lo computa el daemon; aquí solo
// necesitamos un hex plausible para la revisión de diseño
function demoFp(seed: string): string {
  let h = 0x811c9dc5;
  let out = '';
  for (let i = 0; i < 64; i++) {
    h ^= seed.charCodeAt(i % seed.length) + i;
    h = Math.imul(h, 0x01000193);
    out += (h & 0xf).toString(16);
  }
  return out;
}

function approval(
  id: string,
  kind: string,
  agent: string,
  args: Record<string, unknown>,
  labels: Record<string, string>,
  extra?: Partial<ApprovalItem>,
): ApprovalItem {
  const payload = {
    server: kind.split('.')[0]!,
    tool: kind.split('.').slice(1).join('.'),
    arguments: args,
  };
  const now = Date.now();
  return {
    v: 1,
    id,
    mode: 'approval',
    kind,
    title: kind,
    origin: { agent, server: payload.server, tool: payload.tool },
    createdAt: now - 1000 * 60 * (Math.random() * 5 + 0.5),
    expiresAt: now + 1000 * 60 * 55,
    payload,
    fingerprint: demoFp(id + kind),
    state: 'pending',
    fields: Object.entries(args)
      .slice(0, 4)
      .map(([key, value]) => ({
        key,
        label: labels[key] ?? key,
        value: typeof value === 'string' ? value : JSON.stringify(value),
      })),
    ...extra,
  };
}

export function demoItems(): (ApprovalItem | NoticeItem)[] {
  const now = Date.now();
  return [
    approval(
      'demo-gmail-01',
      'gmail.send_message',
      'openclaw',
      {
        to: 'maria.gonzalez@cliente.com',
        subject: 'Propuesta Q1 — revisión final',
        body: 'Hola María, adjunto la propuesta revisada con los cambios que acordamos…',
      },
      { to: 'para', subject: 'asunto', body: 'cuerpo' },
      { riskClass: 'external' },
    ),
    approval(
      'demo-cal-02',
      'calendar.delete_event',
      'devin',
      {
        summary: 'Sync semanal — Rubacorp',
        start: 'mañana 10:00',
        attendees: '4 invitados',
      },
      { summary: 'evento', start: 'cuándo', attendees: 'invitados' },
      {
        holdReason: 'irreversible — destructiveHint del servidor; la política exige juicio humano',
        riskClass: 'irreversible',
      },
    ),
    approval(
      'demo-notion-03',
      'notion.create_page',
      'openclaw',
      {
        parent: 'Bitácora / Kyro',
        title: 'Decisiones del diseño de la isla',
      },
      { parent: 'en', title: 'título' },
      { riskClass: 'reversible' },
    ),
    {
      v: 1,
      id: 'demo-notice-01',
      mode: 'notice',
      kind: 'commitment.aging',
      title: 'Compromiso envejeciendo: "responder a César sobre el deploy" — 2 días',
      origin: { agent: 'nous', server: 'nous', tool: 'check_commitments' },
      createdAt: now - 1000 * 60 * 12,
      state: 'active',
    } as NoticeItem,
  ];
}
