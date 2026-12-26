// benchmarks del protocolo — rondas 9-11. Correr: yarn workspace @kyro/protocol bench
import { bench, describe } from 'vitest';
import { createHash } from 'node:crypto';
import { canonicalJson } from './canonical';
import { sha256Hex } from './sha256';
import { fingerprintPayload } from './fingerprint';

const small = {
  server: 'gmail',
  tool: 'send_message',
  arguments: { to: 'x@y.com', subject: 'hola' },
};
const large = {
  server: 'notion',
  tool: 'create_page',
  arguments: {
    title: 'Bitácora completa del proyecto con bastante texto para simular payloads realistas',
    blocks: Array.from({ length: 40 }, (_, i) => ({
      type: 'paragraph',
      text: `bloque ${i} `.repeat(20),
      meta: { idx: i, tags: ['a', 'b', 'c'] },
    })),
  },
};
const canonicalSmall = canonicalJson(small);

describe('canonicalJson', () => {
  bench('payload pequeño', () => {
    canonicalJson(small);
  });
  bench('payload grande (~40 bloques)', () => {
    canonicalJson(large);
  });
});

describe('sha256 — portable vs node:crypto (referencia)', () => {
  bench('portable TS puro', () => {
    sha256Hex(canonicalSmall);
  });
  bench('node:crypto nativo', () => {
    createHash('sha256').update(canonicalSmall, 'utf8').digest('hex');
  });
});

describe('fingerprintPayload end-to-end', () => {
  bench('canonical + sha256 completo', () => {
    fingerprintPayload(small);
  });
});
