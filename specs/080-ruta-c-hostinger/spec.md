# 080 — Ruta C: desplegar con el conector de Hostinger, sin terminal

**Estado**: implementado (rama `feat/ruta-c-hostinger`) · **Tipo**: spec ligero
(sin cambios de modelo ni de contrato; Principio VI).

## Por qué

Con el conector de Hostinger, el chat de Claude (incluso el plan gratis) puede
manejar DNS, firewall, snapshots y el Docker Manager del VPS. El Docker
Manager recibe un compose (YAML o URL) y variables `CLAVE=valor`, pero **no
clona el repo**: el `docker-compose.yml` de la raíz falla ahí porque trae
`build: .`, monta `./Caddyfile` y espera un `.env` con secretos hechos por
`pnpm init-env`.

## Qué

1. `deploy/hostinger/docker-compose.yml`, autocontenido: imágenes fijadas
   (`vocero-crm` a la versión de `package.json`, `nea-agent`, `postgres:16-alpine`,
   `caddy`, `alpine`), sin `build` ni montajes de archivos, Caddy configurado
   desde `command` (`caddy reverse-proxy`, que entrega `text/event-stream`
   sin buffer).
2. Servicio `secrets` de una sola vez: si faltan, escribe en el volumen
   `vocero_secrets` `BETTER_AUTH_SECRET`, `ENCRYPTION_KEY` (32 bytes base64),
   `META_WEBHOOK_VERIFY_TOKEN`, `BOT_API_KEY` y `POSTGRES_PASSWORD`. Si existen
   no los toca (escritura atómica con `mv`). Postgres usa
   `POSTGRES_PASSWORD_FILE`; `app` y `nea` los cargan en su `entrypoint` y
   siguen con el entrypoint/CMD originales de su imagen (sin imagen nueva).
3. `DOMAIN` es la única variable obligatoria; `APP_BASE_URL=https://${DOMAIN}`.
4. `INSTALL-IA.md` → «Ruta C» con los pasos exactos para el asistente
   (herramientas del MCP de Hostinger 7.3.0), y una línea al principio del
   README que apunta ahí.

## Criterios de aceptación

- Desde una carpeta con solo ese archivo, `DOMAIN=localhost docker compose up -d`
  deja todo sano: `/api/health` ok, registro del dueño, la bandeja abre y el
  SSE llega por Caddy sin esperar.
- Un segundo `up` (incluso `--force-recreate`) no cambia los secretos.
- Sin `DOMAIN`, Compose se niega a arrancar con un mensaje claro.
- `tests/unit/compose-hostinger.test.ts` lo vigila: versión fijada, sin
  `build`/montajes relativos, `$$` en los scripts, documentación enlazada.

Guion: `tests/e2e/us-ruta-hostinger.md`.
