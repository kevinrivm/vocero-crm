# 081 — La app de Meta de «Conectar con Meta» se configura desde Ajustes

**Feature Branch**: `081-meta-app-desde-ajustes`

**Created**: 2026-12-08

**Status**: Especificada antes de escribir código. Implementada; typecheck,
lint, 1744 pruebas unitarias, build y el arnés E2E contra el wa-mock en verde
en los dos modos (app desde Ajustes: 57/57; app del entorno: 32/32). Sin
verificar todavía contra Meta real.

**Input**: con la 066, «Conectar con Meta» (Embedded Signup v4) solo aparece
si la instancia trae `META_APP_ID`, `META_EMBEDDED_CONFIG_ID` y
`META_APP_SECRET` en el entorno. Quien despliega Vocero y entra a Ajustes →
WhatsApp no ve el botón ni sabe por qué: la tarjeta no se dibuja. Kevin pidió
que la opción esté siempre en la interfaz y que la app se configure ahí.

**Carril**: ciclo completo (Principio VI): tabla nueva (migración aditiva),
rutas nuevas, cambio de contrato del `GET` de la 066.

## Decisiones

| Tema | Decisión |
|---|---|
| Dónde se guarda | Tabla nueva `meta_app_settings`, una fila por organización (`organization_id` UNIQUE). App ID y Configuration ID en claro (viajan al navegador de todos modos); el App Secret cifrado con AES-256-GCM (`lib/crypto`), hacia fuera solo sus últimos 4 |
| Precedencia | La fila manda; sin fila, las tres variables del entorno son el respaldo (mismo patrón que Ajustes → IA). Las instancias que ya usan variables no cambian |
| Firma del webhook | **No cambia**: `x-hub-signature-256` se sigue validando con `META_APP_SECRET` del entorno. El secreto guardado en Ajustes solo canjea el `code` del Embedded Signup. Mezclarlos permitiría que un secreto de otra app tumbara la entrada de mensajes |
| Validación al guardar | Se pide a Meta un token de app (`oauth/access_token?grant_type=client_credentials`). Si Meta rechaza App ID + secreto (4xx) → 422 y no se guarda. Si Meta no responde (red o 5xx) → se guarda y se avisa «sin verificar» (un hipo del proveedor no bloquea la configuración). Con el token de app se lee el nombre de la app (best-effort) para mostrarlo. El Configuration ID no tiene comprobación por API: solo se valida que sea numérico |
| Quién | Solo `canConfigure` (owner/admin), mismo origen y límite de tasa, como el `POST` de la 066 |
| Cambiar solo el Configuration ID | El secreto es opcional en el `PUT` cuando ya hay fila **con el mismo App ID**; si cambia el App ID, el secreto es obligatorio (un secreto es de una app) |
| Quitar | `DELETE` borra la fila: vuelve el respaldo del entorno o, sin él, el formulario |

## Historias

### H1 — La tarjeta siempre está

En Ajustes → WhatsApp la tarjeta **«Conectar con Meta»** aparece siempre para
quien configura:

- **Sin app** (ni fila ni entorno): un formulario con *App ID*,
  *Configuration ID* y *App Secret*, más los valores que hay que pegar en el
  panel de Meta (el dominio de esta instancia para «Dominios permitidos para
  el SDK de JavaScript» y «Dominios de la app») y de dónde sale cada dato.
- **Con app**: el botón «Conectar con Meta» de siempre, una línea con la app
  en uso (nombre si se conoce, App ID, de dónde viene: *guardada aquí* o
  *variables del servidor*) y «Cambiar app de Meta», que abre el mismo
  formulario. Si viene de la fila, también «Quitar».

Un `member` ve la tarjeta solo si hay app, con el texto de la 066 («Solo
quien administra la cuenta puede conectar WhatsApp»). Sin app no ve nada.

### H2 — Guardar la app

`PUT /api/settings/whatsapp/embedded/app` `{ appId, configId, appSecret? }`:

- 200 `{ app, verified: true }` si Meta reconoció App ID + secreto.
- 200 `{ app, verified: false }` si Meta no respondió; la UI avisa.
- 422 `meta_rechazo` si Meta rechazó; nada cambia.
- 422 `falta_secreto` si no hay fila con ese App ID y no llega secreto.
- 400 si App ID o Configuration ID no son numéricos.
- 403 sin rol o desde otro origen; 429 por tasa.

Ni la respuesta ni los logs llevan el secreto.

### H3 — El alta usa la app que toca

`GET /api/settings/whatsapp/embedded` ya no responde 404: devuelve `ready`,
`canManage`, `source` (`org` | `env` | `null`) y, para quien configura,
`appId`, `configId`, `graphVersion`, `appName`, `secretLast4`,
`publicDomain`. El `POST` (alta) resuelve la app de la organización de la
sesión y canjea el `code` con ESE secreto; sin app sigue en 404.

## Criterios de aceptación

- **CA-1** Sin fila ni entorno, el dueño ve el formulario y no el botón; el
  `GET` responde 200 `ready:false`, y el `POST` de alta 404.
- **CA-2** Guardar App ID + Config ID + secreto válidos → aparece el botón y
  el alta completa conecta el número (canje con el secreto guardado).
- **CA-3** Secreto incorrecto → 422 `meta_rechazo`, no se guarda nada.
- **CA-4** Meta caído al guardar → se guarda con `verified:false` y el
  botón aparece.
- **CA-5** Con entorno y fila a la vez, manda la fila; al quitarla vuelve el
  entorno (`source: env`).
- **CA-6** El secreto jamás sale: ni en `GET`, ni en `PUT`, ni en errores;
  solo `secretLast4`. En la BD va cifrado.
- **CA-7** La firma del webhook sigue con `META_APP_SECRET` del entorno.
- **CA-8** Un `member` no puede `PUT`/`DELETE` (403) y no ve el formulario.
- **CA-9** Cambiar solo el Configuration ID con el mismo App ID no exige
  secreto; cambiar el App ID sí.

## Plan

- `drizzle/0033_meta_app_settings.sql` + `schema.metaAppSettings` (prefijo
  `mapp`).
- `src/server/whatsapp/meta-app.ts`: leer/guardar/quitar la fila,
  `verificarApp()` contra Graph, y `resolverAppEmbebida(orgId)` con la
  precedencia fila → entorno.
- `src/server/whatsapp/embedded.ts`: `embeddedConfig()` pasa a ser async por
  organización; `canjearCodigo` recibe la config.
- Rutas: `GET`/`POST` de la 066 actualizadas; nueva
  `src/app/api/settings/whatsapp/embedded/app/route.ts` (`PUT`, `DELETE`).
- UI: `embedded-signup.tsx` con los dos estados y el formulario.
- wa-mock: apps sembradas (`app: { appId, secret, name }` en
  `/api/dev/wa-mock/embedded`), `grant_type=client_credentials` y
  `GET /{appId}`; el canje acepta el secreto del entorno o el de una app
  sembrada. Un App ID `5…` simula a Meta caído (503).
- Pruebas: unitarias de la resolución y la validación; el arnés
  `scripts/e2e-embedded-signup.mjs` extendido con la parte 0 (sin app →
  formulario → guardar → alta) y los caminos infelices.

## Tareas

- [x] T1 Migración + esquema + prefijo de id
- [x] T2 `meta-app.ts` (CRUD cifrado, verificación, resolución)
- [x] T3 `embedded.ts` y rutas de la 066 por organización
- [x] T4 Ruta `embedded/app` (PUT/DELETE) con rol, origen y tasa
- [x] T5 UI de la tarjeta (formulario, app en uso, cambiar, quitar)
- [x] T6 wa-mock: apps, token de app, nombre, Meta caído
- [x] T7 Unitarias
- [x] T8 Arnés E2E extendido + guion `tests/e2e/us-embedded-signup.md`
- [x] T9 Gate técnico + self-test en vivo con navegador
- [x] T10 `.env.example`, `docs/embedded-signup.md` y README (el CHANGELOG va con la release)

## Pendiente

- Probarlo contra Meta real: guardar una app de verdad en Ajustes y conectar
  un número con el botón.
- La entrada del CHANGELOG, al publicar la versión: es una **menor** (tabla
  nueva, migración `0033` aplicada al arrancar; ninguna variable nueva).
