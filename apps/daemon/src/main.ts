// kyro-daemon — proceso persistente de la membrana.
// Uso: tsx src/main.ts [ruta-config]   (default: ./kyro.config.json)

import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { GatewayEngine, McpUpstreamConnection, startExpirySweep } from '@kyro/gateway';
import type { Channel } from '@kyro/gateway';
import { createCliChannel } from '@kyro/channel-cli';
import { parseDaemonConfig } from './config.js';
import { PersistenceChannel, loadPersistedItems, defaultItemsPath } from './persistence.js';
import { SurfaceHub, startDaemonServer } from './server.js';

export async function boot(configPath: string): Promise<{
  close: () => Promise<void>;
  port: number;
}> {
  const rawConfig = JSON.parse(await readFile(configPath, 'utf8')) as unknown;
  const parsed = parseDaemonConfig(rawConfig);
  if ('errors' in parsed) {
    throw new Error(`config inválida:\n  - ${parsed.errors.join('\n  - ')}`);
  }
  const config = parsed.config;

  // persistencia como canal — seeded con lo que el archivo tenía
  const itemsPath = defaultItemsPath(config.dataDir);
  const persisted = await loadPersistedItems(itemsPath);
  const persistence = new PersistenceChannel(itemsPath);
  persistence.seed(persisted);

  // upstreams stdio — uno caído no tumba al daemon: queda fuera y sus
  // tools simplemente no existen (el agente recibe unknown_tool)
  const upstreams = new Map<string, McpUpstreamConnection>();
  const serverIds: string[] = [];
  for (const [id, up] of Object.entries(config.upstreams)) {
    if (up.enabled === false) continue;
    try {
      const conn = await McpUpstreamConnection.connectStdio(
        id,
        up.command,
        up.args ?? [],
        expandEnv(up.env),
      );
      upstreams.set(id, conn);
      serverIds.push(id);
      console.log(`[kyro] upstream ${id}: ${conn.toolNames().length} tools`);
    } catch (err) {
      console.error(`[kyro] upstream ${id} falló al arrancar — fuera de servicio:`, errMsg(err));
    }
  }

  const hub = new SurfaceHub();
  const channels: Channel[] = [hub, persistence];
  if (config.channels.some((c) => c.type === 'cli')) {
    channels.push(await createCliChannel());
  }

  const engineConfig: ConstructorParameters<typeof GatewayEngine>[0] = {
    upstreams,
    channels,
    initialItems: persisted,
    audit: {
      record: (entry) => {
        console.log(`[audit] ${entry.event}`, entry.itemId ?? '', entry.agent ?? '');
      },
    },
  };
  if (config.manifest !== undefined) engineConfig.manifest = config.manifest;
  if (config.ttlMs !== undefined) engineConfig.ttlMs = config.ttlMs;
  const engine = new GatewayEngine(engineConfig);

  await engine.start();
  await engine.expireSweep(); // lo que expiró mientras el daemon estaba caído
  const stopSweep = startExpirySweep(engine);

  const server = await startDaemonServer({
    engine,
    hub,
    port: config.port,
    dataDir: config.dataDir,
    serverIds,
    upstreamTools: (id) => upstreams.get(id)?.toolNames() ?? [],
    annotationsFor: (id, tool) => upstreams.get(id)?.annotationsFor(tool),
    // F10 — las reglas creadas en caliente se persisten al config: la política
    // aprendida sobrevive reinicios (a diferencia de los grants, que no — por diseño)
    onRuleAdded: (rule) => {
      void (async () => {
        try {
          const current = JSON.parse(await readFile(configPath, 'utf8')) as Record<string, unknown>;
          const manifest = (current.manifest ?? {}) as Record<string, string>;
          manifest[rule.pattern] = rule.class;
          current.manifest = manifest;
          await writeFile(configPath, JSON.stringify(current, null, 2) + '\n', 'utf8');
        } catch {
          // persistencia best-effort: la regla ya vive en memoria — un config
          // ilegible no debe romper el gesto del humano
        }
      })();
    },
  });

  console.log(`[kyro] daemon listo en http://127.0.0.1:${config.port}/mcp`);
  console.log(`[kyro] token en ${config.dataDir}/daemon-token — los agentes y la isla lo usan`);
  console.log(`[kyro] ${persisted.length} items hidratados, ${serverIds.length} upstreams`);

  return {
    port: config.port,
    close: async () => {
      stopSweep();
      await server.close();
      await engine.stop();
      for (const conn of upstreams.values()) await conn.close();
    },
  };
}

/// Expansión de env: valores '$VAR' o '${VAR}' se leen del proceso host —
/// los secretos viven en el entorno del usuario, no en el archivo de config.
function expandEnv(env: Record<string, string> | undefined): Record<string, string> | undefined {
  if (!env) return undefined;
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    const match = /^\$\{?([A-Z0-9_]+)\}?$/i.exec(value);
    out[key] = match ? (process.env[match[1]!] ?? '') : value;
  }
  return out;
}

function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

// entry point — solo cuando se ejecuta directo
const isMain = process.argv[1]?.endsWith('main.ts') || process.argv[1]?.endsWith('main.js');
if (isMain) {
  const configPath = resolve(process.argv[2] ?? 'kyro.config.json');
  boot(configPath).then(
    () => console.log('[kyro] membrana activa — ctrl+c para detener'),
    (err) => {
      console.error('[kyro] boot falló:', errMsg(err));
      process.exit(1);
    },
  );
}
