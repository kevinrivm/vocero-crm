# 082 — «Conectar con Meta» acepta el número que vive en la app WhatsApp Business (coexistencia)

**Feature Branch**: `082-coexistencia-embedded-signup`

**Created**: 2026-12-10

**Status**: Especificada antes de escribir código. Implementada; typecheck,
lint, 1756 pruebas unitarias, build y el arnés E2E contra el wa-mock en verde
en los dos modos (app desde Ajustes: 85/85; app del entorno: 60/60). Sin
verificar todavía contra Meta real.

**Input**: Kevin intentó conectar, con una instancia del raíz, un número que
usa en la app WhatsApp Business, desde una app de Meta con los permisos
avanzados. La ventana de Meta respondió «Este número se encuentra en la
aplicación de WhatsApp Business, y este socio aún no puede conectar números de
dicha aplicación». El raíz abre la ventana sin `featureType` (la 066 se portó
«sin la coexistencia»), así que Meta solo ofrece números nuevos. Vocero Cloud
ya lo resolvió en su spec 218; esta es el puerto al raíz.

**Carril**: ciclo completo (Principio VI): columna nueva (migración aditiva),
cambio de contrato del `POST` de la 066.

## Lo que ya existe y no cambia

- La bandeja ya lee lo que el dueño contesta desde el teléfono
  (`smb_message_echoes`, spec 008) y las ediciones (074).
- El webhook es uno por instancia (`/api/webhooks/wa/<token>`), con firma si
  hay `META_APP_SECRET`.

## Decisiones

| Tema | Decisión |
|---|---|
| Un solo botón | Como en Cloud (218, D6): la ventana se abre siempre en la variante de coexistencia (`featureType: "whatsapp_business_app_onboarding"`), que en la misma pantalla ofrece conectar la cuenta de la app o escribir un número nuevo. El servidor decide por el evento de cierre: `FINISH` registra; `FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING` no |
| `extras` | `{ setup: {}, featureType, sessionInfoVersion: "3", version: "v4" }`. `sessionInfoVersion: "3"` es obligatorio: sin él Meta ignora el `featureType` (Cloud, D1) |
| Nunca `/register` | En coexistencia el número ya está registrado en la app. Registrarlo por Cloud API lo sacaría del teléfono. No se pide, genera ni muestra PIN |
| Cuenta sin decir | Meta documenta el cierre de coexistencia solo con la cuenta, y a veces sin nada. Sin `waba_id`, el servidor la lee de la autorización (`debug_token` con el token de la app, `granular_scopes` de `whatsapp_business_management`): solo si la autorización es de esta app y nombra exactamente una cuenta |
| Número sin decir | Con `phone_number_id`, se comprueba que sea de la cuenta. Sin él: el único de la cuenta; con varios, el único que Meta reporta en la app (`is_on_biz_app`, hasta 20 números). Si no se puede decidir, no se guarda nada |
| Bandera | `meta_credentials.coexistence` (boolean, default false). El alta embebida la fija siempre (true o false). Guardar a mano el mismo número (renovar el token) la conserva; otro número la apaga |
| Desconexión desde el teléfono | `account_update` con `PARTNER_REMOVED` o `ACCOUNT_OFFBOARDED` de la cuenta conectada marca «hay que reconectar» (`markReconnectRequired`, que ya pausa los envíos). Con número en el aviso, solo si coincide; `ACCOUNT_OFFBOARDED` sin número, solo si la conexión está en coexistencia. A diferencia de Cloud no hace falta una puerta por organización: una instancia es un negocio y el evento entra por el mismo webhook (token de URL + firma) que los mensajes |
| Historial y agenda del teléfono | Fuera (Cloud lo hizo después en su 247). Meta solo deja pedirlos en las 24 h siguientes a conectar; se dice en la tarjeta |

## Historias

### H1 — Conecto el número que ya uso en mi teléfono

1. **Dado** Ajustes → WhatsApp con una app de Meta lista, **cuando** pulso
   «Conectar con Meta», **entonces** la ventana se abre en la variante que
   ofrece conectar la app WhatsApp Business o un número nuevo.
2. **Dado** que termino en Meta con la app, **cuando** llega
   `FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING`, **entonces** el CRM canjea el
   código, identifica cuenta y número, guarda la conexión con la bandera,
   registra el webhook y **no** llama a `/register`. La tarjeta dice
   «Conectado … Sigue funcionando en la app de tu teléfono» y no muestra PIN.
3. **Dado** que Meta no dice la cuenta ni el número y no se pueden deducir,
   **entonces** no se guarda nada y se dice por qué.
4. **Dado** el camino de número nuevo, **entonces** todo ocurre como antes
   (registro con PIN incluido).

### H2 — Veo que el número convive con la app

La tarjeta del número conectado dice que funciona junto con la app WhatsApp
Business, y «Desconectar» avisa de que también hay que desconectarlo desde el
teléfono (WhatsApp Business → Ajustes → Cuenta → Plataforma para empresas).

### H3 — Me entero si el número se desconecta desde la app

**Dado** un número conectado, **cuando** Meta manda `account_update` con
`PARTNER_REMOVED` (o `ACCOUNT_OFFBOARDED` en coexistencia) de su cuenta,
**entonces** la conexión pasa a «hay que reconectar». Un aviso de otra cuenta
o de otro número no cambia nada.

## Criterios de aceptación

- **CA-1** `opcionesDeLogin` lleva `featureType` y `sessionInfoVersion: "3"`.
- **CA-2** El cierre de coexistencia, con o sin `waba_id`/`phone_number_id`,
  termina en conexión guardada con `coexistence = true` y cero `/register`.
- **CA-3** El camino de número nuevo registra como antes y guarda
  `coexistence = false`.
- **CA-4** Ambiguo (varios números, ninguno o varios en la app; cuenta no
  identificable) → 422 sin efectos.
- **CA-5** Guardar a mano el mismo número conserva la bandera; otro la apaga.
- **CA-6** `PARTNER_REMOVED` de la cuenta conectada → `reconnect_required`;
  de otra cuenta → nada.
- **CA-7** Gate técnico y arnés E2E en verde contra el wa-mock.

## Pendiente (humano)

- Conectar un número real de la app WhatsApp Business desde una instancia del
  raíz, recibir un mensaje y ver en la bandeja una respuesta escrita desde el
  teléfono.
- La app de Meta tiene que estar suscrita al campo `smb_message_echoes` (y
  `account_update`) en el panel de Webhooks.
