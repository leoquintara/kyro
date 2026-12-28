# Dogfooding Kyro — membrana en uso diario

Esta es la ruta para vivir con Kyro: daemon permanente, isla en pantalla,
agentes apuntando al gateway. 15 minutos la primera vez.

## 1. Config

```bash
cp apps/daemon/kyro.config.example.json apps/daemon/kyro.config.json
```

El ejemplo arranca con **filesystem** como upstream — real pero seguro:
escrituras de archivos pasan por la membrana sin necesitar credenciales
externas. `gmail` viene `enabled: false` hasta completar su OAuth (paso 4).

## 2. Daemon

```bash
cd apps/daemon && yarn start ./kyro.config.json
```

Debe imprimir upstreams conectados y el puerto. El token queda en
`%USERPROFILE%/.kyro/daemon-token` — lo lee la isla sola.

**Arranque permanente en Windows** (elegir una):

- Carpeta de inicio: `shell:startup` → acceso directo a un `.bat` con
  `cd /d C:/laragon\www\proyectos\kyro\apps\daemon && yarn start ./kyro.config.json`
- Task Scheduler para arranque sin ventana visible.

## 3. Isla

```bash
cd apps/island && yarn tauri dev   # primera vez compila Rust (minutos)
```

Para uso diario: `yarn tauri build` una vez e instalar el `.msi` — arranca
en segundos y vive en el overlay.

## 4. Upstreams con credenciales (gmail)

El ejemplo usa `@gongrzhe/server-gmail-autoauth-mcp` — corre su flujo OAuth
una vez manualmente (`npx -y @gongrzhe/server-gmail-autoauth-mcp` y sigue el
browser), luego pon `enabled: true` en el config y reinicia el daemon.
Cualquier MCP server stdio vale — `command`/`args`/`env` en el config.

## 5. Apuntar agentes al gateway

Agentes MCP se configuran con:

- URL: `http://127.0.0.1:7477/mcp`
- Header: `Authorization: Bearer <contenido de daemon-token>`

A partir de ahí, toda escritura/acción del agente llega a la isla.

## 6. Qué observar el primer día

- ¿Llegan aprobaciones que no deberían llegar? → ajusta el manifiesto
  (o crea la regla desde la isla — queda persistida).
- ¿Algo que debería retenerse pasó directo? → eso es un bug de
  clasificación: repórtalo, es exactamente lo que el dogfooding busca.
- ¿La isla molesta o acompaña? → densidad, posición, quiet hours (F16
  pendiente) son el ajuste fino.

## Troubleshooting

| Síntoma                         | Causa probable                                                                                             |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| isla dice "daemon desconectado" | daemon no corre o el puerto no es 7477                                                                     |
| upstream no aparece en tools    | `enabled: false`, comando inválido, o el server MCP no arranca — corre el `command` a mano y mira el error |
| agente no ve tools              | falta el header Bearer o apunta al puerto equivocado                                                       |
