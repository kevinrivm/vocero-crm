# Coexistencia de Instagram con Meta directo

El guion ejecuta el worker de webhooks, el envío y el despacho al cerebro en
una instancia local de Vocero. Graph y el receptor del despacho son falsos.
Usa una base PostgreSQL desechable. El runner exige destinos locales y un
nombre de base terminado en `_test`.

## Preparación

Desde la raíz de Vocero, iniciar una base vacía y aplicar migraciones. El
ejemplo usa Node 24 y PowerShell para Windows.

```powershell
docker run --rm -d --name vocero-ig-echo-pr-pg -p 127.0.0.1:5571:5432 -e POSTGRES_DB=vocero_echo_test -e POSTGRES_USER=echo_test -e POSTGRES_PASSWORD=local_echo_test postgres:16-alpine
pnpm install --frozen-lockfile
```

Guardar este entorno de prueba en `.env.echo-test`.

```dotenv
APP_BASE_URL=http://127.0.0.1:3471
DATABASE_URL=postgres://echo_test:local_echo_test@127.0.0.1:5571/vocero_echo_test
IG_GRAPH_BASE_URL=http://127.0.0.1:4571
CHANNELS=whatsapp,instagram
META_APP_SECRET=sintetico-echo-secret
META_WEBHOOK_VERIFY_TOKEN=sintetico-echo-webhook
BOT_API_KEY=sintetico-echo-bot-key
BETTER_AUTH_SECRET=sintetico-echo-better-auth
ENCRYPTION_KEY=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=
BRAIN_DISPATCH_URL=http://127.0.0.1:4571/brain
AGENT_COALESCE_MS=2000
AGENT_COALESCE_LARGO_MS=2000
ALLOW_SIGNUP=true
NEXT_TELEMETRY_DISABLED=1
```

```powershell
$env:MIGRATIONS_DIR = Join-Path (Get-Location) 'drizzle'
node --env-file=.env.echo-test scripts/migrate.mjs
pnpm typecheck
pnpm lint
pnpm test
pnpm build
node --env-file=.env.echo-test node_modules/next/dist/bin/next start -H 127.0.0.1 -p 3471
```

Desde otra terminal, ejecutar el guion.

```powershell
node --env-file=.env.echo-test scripts/e2e-instagram-native-echo.mjs
```

El guion comprueba los dos órdenes de llegada del eco propio, el bloqueo de
un envío que espera una pausa concurrente, el rechazo de firmas inválidas,
la deduplicación de la salida nativa y los estados de pausa y ventana. También
comprueba que un eco tardío no impide despachar un nuevo mensaje tras la
reactivación y que la nota enviada al cerebro conserva la atención humana.

Al terminar, detener la app de prueba y ejecutar `docker stop vocero-ig-echo-pr-pg`.

## Verificación con una cuenta de prueba de Meta

En una instancia aislada, conectar una cuenta profesional autorizada mediante
Instagram Login. Configurar `META_APP_SECRET` para la firma y el webhook de
Instagram de esa instancia con la suscripción `messages` y el permiso
`instagram_business_manage_messages`. Iniciar un DM desde una cuenta de
prueba. Responder primero desde Instagram y luego desde Business Suite.
Comprobar que cada eco `is_echo` queda una vez en Bandeja, con la IA en
pausa y la última entrada sin cambios. Enviar desde Vocero y confirmar que
el eco conserva el mismo mensaje en el hilo. Con una pausa vencida, enviar
otro DM de prueba y comprobar la reactivación y la nota del despacho.
[Documentación de mensajería de Meta](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-instagram-login/messaging-api).
