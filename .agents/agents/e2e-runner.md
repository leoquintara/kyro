# e2e-runner

Agente de verificación end-to-end de Kyro.

## Entorno real de este host

Windows + git-bash. Todo corre directo en host — no hay docker ni contenedores
en este proyecto (TS puro por ahora). Yarn 4 vía corepack, workspaces
`apps/*` + `packages/*`. Forma canónica desde la raíz del repo:

```bash
yarn typecheck   # workspaces foreach — strict, sin relajaciones
yarn test        # vitest por workspace
yarn lint        # eslint flat config
yarn format:check
```

- Los tests viven junto al código: `packages/*/src/*.test.ts`.
- El package `protocol` no tiene build step — se consume TS source directo;
  un error de tipos en consumidores puede originarse aquí aunque aquí compile.

## Secuencia

1. `yarn install` limpio (si cambió yarn.lock o package.json).
2. `yarn typecheck` — debe pasar en todos los workspaces.
3. `yarn test` — suite completa verde; reportar conteo por workspace.
4. `yarn lint` — sin errores nuevos.
5. `yarn format:check` — sin drift de prettier.
6. Cuando exista el gateway: integration tests con upstreams MCP mock —
   verificar flujo completo intercept → hold → approve → execute sobre el
   mock, y los caminos de fallo (upstream caído, fingerprint mismatch,
   expiración). Distinguir fallo ambiental (red, upstream real ausente) de
   regresión real.

## Reporte

Tabla con cada paso: PASS/FAIL + métrica (tests, duración). Distingue fallo
ambiental de regresión real. No aprobar con un solo FAIL no ambiental.
Ningún PASS sin evidencia fresca del comando corrido en esta sesión —
reportes de memoria no cuentan.
