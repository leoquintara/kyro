// Config del daemon — validación estricta estilo ecosistema:
// config inválida se rechaza entera con errores legibles, nunca se opera a medias.

import type { RiskClass } from '@kyro/gateway';

export interface UpstreamConfig {
  command: string;
  args?: string[];
  env?: Record<string, string>;
  enabled?: boolean;
}

export interface DaemonConfig {
  port: number;
  dataDir: string;
  upstreams: Record<string, UpstreamConfig>;
  channels: Array<{ type: string; id?: string; config?: Record<string, unknown> }>;
  manifest?: Record<string, RiskClass>;
  ttlMs?: Partial<Record<'irreversible' | 'external', number>>;
}

const RISK_CLASSES = new Set(['read', 'reversible', 'irreversible', 'external']);

export function parseDaemonConfig(raw: unknown): { config: DaemonConfig } | { errors: string[] } {
  const errors: string[] = [];
  if (typeof raw !== 'object' || raw === null) return { errors: ['config no es un objeto'] };
  const c = raw as Record<string, unknown>;

  const port = c.port ?? 7477;
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) {
    errors.push('port debe ser entero 1-65535');
  }

  const dataDir = typeof c.dataDir === 'string' ? c.dataDir : null;
  if (!dataDir) errors.push('dataDir requerido (string)');

  if (typeof c.upstreams !== 'object' || c.upstreams === null) {
    errors.push('upstreams requerido (objeto)');
  }
  const upstreams: Record<string, UpstreamConfig> = {};
  for (const [id, u] of Object.entries((c.upstreams as Record<string, unknown>) ?? {})) {
    if (!/^[a-z0-9-]+$/.test(id)) {
      errors.push(`upstream id inválido: "${id}" — lowercase alfanumérico con guiones`);
      continue;
    }
    if (typeof u !== 'object' || u === null) {
      errors.push(`upstream ${id}: no es objeto`);
      continue;
    }
    const uu = u as Record<string, unknown>;
    if (typeof uu.command !== 'string' || uu.command.length === 0) {
      errors.push(`upstream ${id}: command requerido`);
      continue;
    }
    if (uu.args !== undefined && !Array.isArray(uu.args)) {
      errors.push(`upstream ${id}: args debe ser array de strings`);
      continue;
    }
    if (
      uu.env !== undefined &&
      (typeof uu.env !== 'object' || uu.env === null || Array.isArray(uu.env))
    ) {
      errors.push(`upstream ${id}: env debe ser objeto`);
      continue;
    }
    const entry: UpstreamConfig = { command: uu.command };
    if (Array.isArray(uu.args)) entry.args = uu.args as string[];
    if (uu.env) entry.env = uu.env as Record<string, string>;
    if (uu.enabled !== undefined) entry.enabled = Boolean(uu.enabled);
    upstreams[id] = entry;
  }

  const channels: DaemonConfig['channels'] = [];
  if (c.channels !== undefined) {
    if (!Array.isArray(c.channels)) {
      errors.push('channels debe ser array');
    } else {
      for (const ch of c.channels) {
        if (
          typeof ch !== 'object' ||
          ch === null ||
          typeof (ch as { type?: unknown }).type !== 'string'
        ) {
          errors.push('cada channel requiere type (string)');
          continue;
        }
        channels.push(ch as { type: string });
      }
    }
  }

  const manifest: Record<string, RiskClass> = {};
  if (c.manifest !== undefined) {
    if (typeof c.manifest !== 'object' || c.manifest === null) {
      errors.push('manifest debe ser objeto');
    } else {
      for (const [key, value] of Object.entries(c.manifest)) {
        if (!key.includes('/')) {
          errors.push(`manifest key "${key}" debe ser 'server/tool' o 'server/*'`);
          continue;
        }
        if (typeof value !== 'string' || !RISK_CLASSES.has(value)) {
          errors.push(`manifest "${key}": clase inválida "${String(value)}"`);
          continue;
        }
        manifest[key] = value as RiskClass;
      }
    }
  }

  if (errors.length > 0) return { errors };
  const config: DaemonConfig = {
    port: port as number,
    dataDir: dataDir!,
    upstreams,
    channels,
  };
  if (Object.keys(manifest).length > 0) config.manifest = manifest;
  if (c.ttlMs !== undefined && typeof c.ttlMs === 'object' && c.ttlMs !== null) {
    config.ttlMs = c.ttlMs as Partial<Record<'irreversible' | 'external', number>>;
  }
  return { config };
}
