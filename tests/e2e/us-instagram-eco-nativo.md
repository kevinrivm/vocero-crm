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

Usar una cuenta profesional de Instagram y una app de Meta con Instagram
Login y los permisos `instagram_business_basic` y
`instagram_business_manage_messages`. En el despliegue aislado de Vocero,
guardar el App Secret de Meta en `META_APP_SECRET` y generar un valor privado
para `META_WEBHOOK_VERIFY_TOKEN`. No guardar el token de usuario ni esos
secretos en el repositorio.

En el panel de Meta, elegir Webhooks para Instagram, registrar este callback
HTTPS y usar el mismo valor de verificación que quedó en Vocero.

```text
https://<dominio-vocero>/api/webhooks/ig/<META_WEBHOOK_VERIFY_TOKEN>
```

Seleccionar el campo `messages` y completar la verificación del callback.
Después, autorizar el token de usuario de Instagram en Ajustes → Instagram de
Vocero con el ID `user_id` profesional de la cuenta.

La selección del campo en el panel habilita el evento para la app. También hay
que suscribir la cuenta profesional a esa app con su token de usuario. Este
ejemplo de PowerShell pide el token sin mostrarlo en pantalla:

```powershell
$igAccountId = Read-Host "ID profesional de Instagram"
$igUserTokenSecure = Read-Host "Token de usuario de Instagram" -AsSecureString
$igUserToken = [System.Net.NetworkCredential]::new("", $igUserTokenSecure).Password
$uri = "https://graph.instagram.com/v25.0/$igAccountId/subscribed_apps?subscribed_fields=messages"
try {
  Invoke-RestMethod -Method Post -Uri $uri -Body @{ access_token = $igUserToken }
} finally {
  Remove-Variable igUserToken
  $igUserTokenSecure.Dispose()
}
```

Confirmar que Meta devuelve `success: true`. Iniciar un DM desde una cuenta
de prueba. Responder primero desde Instagram y luego desde Business Suite.
Comprobar que cada eco `is_echo` queda una vez en Bandeja, con la IA en
pausa y la última entrada sin cambios. Enviar desde Vocero y confirmar que
el eco conserva el mismo mensaje en el hilo. Con una pausa vencida, enviar
otro DM de prueba y comprobar la reactivación y la nota del despacho.
[Documentación de mensajería de Meta](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-instagram-login/messaging-api).
[Requisitos y suscripción del webhook](https://developers.facebook.com/documentation/instagram-platform/webhooks/setup).
