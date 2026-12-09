# US — Ruta C: el compose de Hostinger se basta solo (spec 080)

Sin mocks: usa las imágenes publicadas. Puertos 80 y 443 libres.

1. Carpeta vacía con solo `deploy/hostinger/docker-compose.yml`.
2. Sin `DOMAIN`: `docker compose config -q` → error «Falta DOMAIN».
3. `DOMAIN=localhost docker compose -p hostingertest up -d` →
   `secrets` sale 0 con `[secrets] generados`; `postgres`, `app` y `nea`
   *healthy*; `caddy` con `certificate obtained successfully`.
4. `curl -sk https://localhost/api/health` → `{"ok":true,"version":"<package.json>",…,"mediaWritable":true}`.
5. Navegador (Playwright con `ignoreHTTPSErrors`): `/` → `/login`; registro en
   `/register` → `/onboarding`; `/inbox` carga la Bandeja.
6. Con la sesión: `fetch("/api/events")` responde 200 `text/event-stream` y
   el primer trozo (`: conectado`) llega en milisegundos (Caddy no lo
   retiene). `GET /api/agent/brain-status` → `external.health.host = "nea:8000"`.
7. Hash de `/secrets/env` (montando el volumen en un alpine), luego
   `up -d --force-recreate`: los logs de `secrets` dicen `ya existen; no se
   tocan` y el hash es el mismo.
8. Limpieza: `docker compose -p hostingertest down -v`.

Corrido el 2026-12-08 con 2.12.2: verde en los 8 pasos.
