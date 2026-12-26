import { describe, it, expect } from 'vitest';
import {
  parseActionableItem,
  parseDecisionMessage,
  parseSurfaceEvent,
  canonicalJson,
  fingerprintPayload,
  dedupKeyFor,
  type ApprovalItem,
  type NoticeItem,
} from './index';

const ORIGIN = { agent: 'openclaw', server: 'gmail', tool: 'send_message' };

function makeApproval(): ApprovalItem {
  const payload = {
    server: 'gmail',
    tool: 'send_message',
    arguments: { to: 'ruba@example.com', subject: 'Minuta EDI', body: 'Hola...' },
  };
  return {
    v: 1,
    id: 'a1b2c3d4-0000-4000-8000-000000000001',
    mode: 'approval',
    kind: 'email.send',
    title: 'Enviar minuta EDI a Ruba',
    origin: ORIGIN,
    createdAt: 1738000000000,
    payload,
    fingerprint: fingerprintPayload(payload),
    state: 'pending',
  };
}

function makeNotice(): NoticeItem {
  return {
    v: 1,
    id: 'n1',
    mode: 'notice',
    kind: 'loop.aging',
    title: 'Audit de landings legacy lleva 30 días abierto',
    origin: { agent: 'nous', server: 'nous', tool: 'open_commitments' },
    createdAt: 1738000000000,
    state: 'active',
  };
}

describe('parseActionableItem', () => {
  it('acepta un approval item válido completo', () => {
    const item = makeApproval();
    item.body = '## Borrador\n\nTexto del email';
    item.fields = [
      { label: 'Para', value: 'ruba@example.com' },
      { label: 'Asunto', value: 'Minuta EDI' },
    ];
    item.holdReason = 'envío a destinatario externo';
    item.expiresAt = 1738003600000;
    item.dedupKey = 'abc123';
    const parsed = parseActionableItem(JSON.parse(JSON.stringify(item)));
    expect(parsed).toEqual(item);
  });

  it('acepta un notice item válido mínimo', () => {
    expect(parseActionableItem(makeNotice())).toEqual(makeNotice());
  });

  it('roundtrip JSON preserva el item exactamente', () => {
    const item = makeApproval();
    const parsed = parseActionableItem(JSON.parse(JSON.stringify(item)));
    expect(parsed).toEqual(item);
  });

  it('rechaza v desconocida', () => {
    expect(parseActionableItem({ ...makeApproval(), v: 2 })).toBeNull();
  });

  it('rechaza sin v', () => {
    const raw = makeApproval() as unknown as Record<string, unknown>;
    delete raw.v;
    expect(parseActionableItem(raw)).toBeNull();
  });

  it('rechaza fingerprint que no es sha256 hex', () => {
    expect(parseActionableItem({ ...makeApproval(), fingerprint: 'zz' })).toBeNull();
    expect(parseActionableItem({ ...makeApproval(), fingerprint: 'A'.repeat(64) })).toBeNull();
  });

  it('rechaza state inválido', () => {
    expect(parseActionableItem({ ...makeApproval(), state: 'weird' })).toBeNull();
  });

  it('rechaza mode desconocido', () => {
    expect(parseActionableItem({ ...makeApproval(), mode: 'maybe' })).toBeNull();
  });

  it('rechaza origin incompleto', () => {
    expect(parseActionableItem({ ...makeApproval(), origin: { agent: 'x' } })).toBeNull();
  });

  it('rechaza fields malformados', () => {
    expect(
      parseActionableItem({ ...makeApproval(), fields: [{ label: 1, value: 'x' }] }),
    ).toBeNull();
  });

  it('rechaza payload sin arguments', () => {
    expect(
      parseActionableItem({ ...makeApproval(), payload: { server: 'g', tool: 't' } }),
    ).toBeNull();
  });

  it('rechaza non-objects y null', () => {
    expect(parseActionableItem(null)).toBeNull();
    expect(parseActionableItem('str')).toBeNull();
    expect(parseActionableItem(42)).toBeNull();
  });

  it('acepta resolution válida con note de denegación', () => {
    const item = makeApproval();
    item.state = 'denied';
    item.resolution = {
      decidedBy: 'human',
      channel: 'island',
      decidedAt: 1738000001000,
      note: 'no es el tono que quiero con Ruba',
    };
    expect(parseActionableItem(JSON.parse(JSON.stringify(item)))).toEqual(item);
  });
});

describe('parseDecisionMessage', () => {
  const fp = 'a'.repeat(64);

  it('acepta approve con fingerprint', () => {
    expect(parseDecisionMessage({ v: 1, type: 'approve', id: 'x', fingerprint: fp })).toEqual({
      v: 1,
      type: 'approve',
      id: 'x',
      fingerprint: fp,
    });
  });

  it('rechaza approve sin fingerprint — el echo es obligatorio', () => {
    expect(parseDecisionMessage({ v: 1, type: 'approve', id: 'x' })).toBeNull();
  });

  it('acepta deny con note', () => {
    expect(parseDecisionMessage({ v: 1, type: 'deny', id: 'x', note: 'no' })).toEqual({
      v: 1,
      type: 'deny',
      id: 'x',
      note: 'no',
    });
  });

  it('acepta ack y dismiss', () => {
    expect(parseDecisionMessage({ v: 1, type: 'ack', id: 'x' })).not.toBeNull();
    expect(parseDecisionMessage({ v: 1, type: 'dismiss', id: 'x' })).not.toBeNull();
  });

  it('rechaza type desconocido', () => {
    expect(parseDecisionMessage({ v: 1, type: 'yolo', id: 'x' })).toBeNull();
  });
});

describe('parseSurfaceEvent', () => {
  it('acepta snapshot con items válidos', () => {
    const ev = { v: 1, type: 'snapshot', items: [makeApproval(), makeNotice()] };
    expect(parseSurfaceEvent(JSON.parse(JSON.stringify(ev)))).not.toBeNull();
  });

  it('rechaza snapshot con un item inválido — nunca parseo a medias', () => {
    const ev = { v: 1, type: 'snapshot', items: [makeApproval(), { bad: true }] };
    expect(parseSurfaceEvent(JSON.parse(JSON.stringify(ev)))).toBeNull();
  });

  it('acepta upsert y remove', () => {
    expect(parseSurfaceEvent({ v: 1, type: 'upsert', item: makeNotice() })).not.toBeNull();
    expect(parseSurfaceEvent({ v: 1, type: 'remove', id: 'x' })).not.toBeNull();
  });
});

describe('canonicalJson', () => {
  it('ordena claves recursivamente — orden de inserción no importa', () => {
    const a = canonicalJson({ z: 1, a: { y: 2, b: 3 }, m: 'x' });
    const b = canonicalJson({ m: 'x', a: { b: 3, y: 2 }, z: 1 });
    expect(a).toBe(b);
    expect(a).toBe('{"a":{"b":3,"y":2},"m":"x","z":1}');
  });

  it('omite undefined', () => {
    expect(canonicalJson({ a: 1, b: undefined })).toBe('{"a":1}');
  });

  it('arrays preservan orden — el orden es significativo', () => {
    expect(canonicalJson([2, 1])).not.toBe(canonicalJson([1, 2]));
  });

  it('rechaza números no finitos', () => {
    expect(() => canonicalJson({ x: NaN })).toThrow();
    expect(() => canonicalJson({ x: Infinity })).toThrow();
  });
});

describe('fingerprintPayload', () => {
  const base = {
    server: 'gmail',
    tool: 'send_message',
    arguments: { to: 'a@b.com', subject: 's', body: 'cuerpo' },
  };

  it('es estable ante reordenamiento de claves', () => {
    const reordered = {
      tool: 'send_message',
      arguments: { body: 'cuerpo', subject: 's', to: 'a@b.com' },
      server: 'gmail',
    };
    expect(fingerprintPayload(base)).toBe(fingerprintPayload(reordered));
  });

  it('cambia si cambia cualquier argumento — anti-TOCTOU', () => {
    const tampered = {
      ...base,
      arguments: { ...base.arguments, body: 'cuerpo alterado' },
    };
    expect(fingerprintPayload(base)).not.toBe(fingerprintPayload(tampered));
  });

  it('cambia si cambia el server o tool', () => {
    expect(fingerprintPayload(base)).not.toBe(
      fingerprintPayload({ ...base, tool: 'delete_message' }),
    );
  });

  it('produce sha256 hex de 64 chars', () => {
    expect(fingerprintPayload(base)).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('dedupKeyFor', () => {
  it('colapsa reintentos idénticos del mismo agente', () => {
    const payload = { server: 'g', tool: 't', arguments: { x: 1 } };
    expect(dedupKeyFor('openclaw', payload)).toBe(dedupKeyFor('openclaw', payload));
  });

  it('distingue agentes distintos con el mismo payload', () => {
    const payload = { server: 'g', tool: 't', arguments: { x: 1 } };
    expect(dedupKeyFor('openclaw', payload)).not.toBe(dedupKeyFor('devin', payload));
  });
});

describe('sha256 portable', () => {
  it('vector NIST conocido de "abc"', async () => {
    const { sha256Hex } = await import('./sha256.js');
    expect(sha256Hex('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });
  it('fingerprints del engine siguen idénticos a node:crypto', async () => {
    const { sha256Hex } = await import('./sha256.js');
    // vector calculado con node:crypto sha256 sobre canonical de este payload exacto
    expect(sha256Hex('{"a":1,"b":"x"}')).toBe(
      'ecf9e98ec0641e23113ff3ce8bdc78d0ddd249886517fd4a7f68cc83d4e65667',
    );
  });
});
