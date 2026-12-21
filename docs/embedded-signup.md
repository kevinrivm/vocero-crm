# «Conectar con Meta» (Embedded Signup v4)

Desde la spec [066](../specs/066-embedded-signup/spec.md), **Ajustes →
WhatsApp** puede mostrar un botón **«Conectar con Meta»**: quien administra la
cuenta autoriza su WhatsApp en la ventana oficial de Meta y Vocero canjea el
código, registra el número, guarda las credenciales cifradas y registra el
webhook en la Cuenta de WhatsApp, en la Cuenta de mensajes y en el número. Sin
pegar tokens.

Es opcional. El formulario manual (WABA ID + Phone Number ID + token) sigue
igual.

Desde la spec [082](../specs/082-coexistencia-embedded-signup/spec.md) sirve
también para el número que **ya vive en la app WhatsApp Business** del
teléfono (coexistencia): la ventana de Meta ofrece conectar esa app o escribir
un número nuevo, y el número de la app sigue funcionando en el teléfono.

## 1. La app de Meta: en Ajustes o en variables

Desde la spec [081](../specs/081-meta-app-desde-ajustes/spec.md), la tarjeta
«Conectar con Meta» está siempre en Ajustes → WhatsApp para quien administra
la cuenta. Sin app, pide tres datos: **App ID**, **Configuration ID** y
**clave secreta de la app**. Al guardar, Vocero le pide a Meta un token de app
para comprobar que App ID y clave son de la misma app (si Meta los rechaza no
se guarda nada; si Meta no responde, se guarda «sin verificar»). La clave se
guarda cifrada y solo se usa para canjear el código del popup: **la firma de
los webhooks sigue con `META_APP_SECRET` del servidor**.

Lo guardado en Ajustes manda. Las variables de abajo son el respaldo mientras
no haya nada guardado (útil para instalaciones automatizadas); «Quitar» en la
tarjeta vuelve a ellas.

### Variables (respaldo)

| Variable | Valor | Dónde sale |
|---|---|---|
| `META_APP_ID` | El App ID (solo dígitos) | Panel de la app › Configuración › Básica |
| `META_EMBEDDED_CONFIG_ID` | El ID de la configuración de login (solo dígitos) | Facebook Login for Business › Configuraciones (paso 3) |
| `META_APP_SECRET` | La clave secreta de **la misma** app | Panel de la app › Configuración › Básica |

`META_APP_SECRET` ya existía (firma de los webhooks); aquí además canjea el
código del popup. Las tres van en el **runtime** de la plataforma (Coolify:
Environment Variables, sin «Build Variable»). Cambiarlas exige redesplegar,
no solo reiniciar.

La versión del SDK es `META_GRAPH_API_VERSION` (por defecto `v25.0`).

## 2. Dominio de la instancia

La instancia tiene que servirse por **HTTPS** en un dominio fijo (el de
`APP_BASE_URL`, p. ej. `https://agente.avisa.pe`). Meta no acepta comodines,
`http` ni URLs dinámicas.

## 3. Panel de Meta (developers.facebook.com › tu app)

**a) Configuración › Básica**
- *Dominios de la app*: `agente.avisa.pe` (tu dominio, sin `https://`).
- Copia el **identificador de la app** y la **clave secreta**: van en Ajustes
  → WhatsApp (o en `META_APP_ID` / `META_APP_SECRET`).

**b) Agrega el producto «Inicio de sesión con Facebook para empresas»**
(Facebook Login for Business) si la app aún no lo tiene.

**c) Facebook Login for Business › Configuración** (Settings → *Client OAuth
settings*), en **Sí**:
- Inicio de sesión con OAuth de cliente (*Client OAuth login*)
- Inicio de sesión con OAuth web (*Web OAuth login*)
- Forzar HTTPS (*Enforce HTTPS*)
- Inicio de sesión con navegador integrado (*Embedded Browser OAuth Login*)
- Usar modo estricto para URI de redireccionamiento (*Use Strict Mode*)
- Inicio de sesión con el SDK para JavaScript (*Login with the JavaScript SDK*)

Y los dos campos de dominio:
- *URI de redireccionamiento de OAuth válidos*: `https://agente.avisa.pe/`
- *Dominios permitidos para el SDK para JavaScript*: `https://agente.avisa.pe`

Guarda los cambios.

**d) Facebook Login for Business › Configuraciones › Crear configuración**
(en la UI en español puede llamarse «Ajustes › Crear ajuste»):
1. Nombre: p. ej. «Vocero — Embedded Signup».
2. Variación de inicio de sesión: **WhatsApp Embedded Signup**.
3. Productos: **solo WhatsApp Cloud API**. No marques Marketing Messages,
   Conversions API ni anuncios: cada producto pide sus permisos y, si alguno
   no tiene acceso avanzado, el alta falla entera. Los productos no se pueden
   cambiar después (hay que crear otra configuración).
4. Vencimiento del token de acceso: **Nunca**.
5. Permisos: `whatsapp_business_management` y `whatsapp_business_messaging`
   (los marca el producto).
6. Crear → copia el **ID de la configuración**: es el *Configuration ID* de
   Ajustes → WhatsApp (o `META_EMBEDDED_CONFIG_ID`).

**e) Webhook de la app** (WhatsApp › Configuración): igual que en el alta
manual, la app necesita una callback URL propia y el campo `messages`
suscrito. Vocero pone el override de esta instancia solo, al conectar. Para
la coexistencia suscribe además `smb_message_echoes` (lo que el dueño contesta
desde el teléfono llega a la bandeja) y `account_update` (si el número se
desconecta desde la app, la conexión pasa a «hay que reconectar»).

## 4. Quién puede completar el popup

- Mientras la app tenga **acceso estándar**, solo perfiles con **rol en la
  app** (administrador, desarrollador o evaluador) completan el diálogo; los
  demás ven «Función no disponible» o el error `#2655111`. Así se graba el
  video de App Review antes de la aprobación.
- Con **acceso avanzado** a `whatsapp_business_management`,
  `whatsapp_business_messaging` y `public_profile`, cualquier negocio puede
  conectarse.
- El portafolio **dueño de la app** no aparece en el selector del popup: Meta
  no deja onboardear por Embedded Signup un número hacia el mismo portafolio
  que posee la app. Para eso, alta manual con token de usuario del sistema.

## 5. Qué hace Vocero al pulsar

1. `FB.init({ appId, version, xfbml: false, cookie: false, fedCM: false })`.
   `fedCM: false` es obligatorio: con FedCM el SDK descarta `config_id` y el
   código nunca llega.
2. `FB.login` con `config_id`, `response_type: "code"`,
   `override_default_response_type: true` y
   `extras: { setup: {}, featureType: "whatsapp_business_app_onboarding", sessionInfoVersion: "3", version: "v4" }`.
   Sin `featureType` Meta rechaza un número de la app WhatsApp Business con
   «este socio aún no puede conectar números de dicha aplicación»; sin
   `sessionInfoVersion: "3"` ignora el `featureType`.
3. Escucha el mensaje `WA_EMBEDDED_SIGNUP` de `facebook.com` (`FINISH`: WABA y
   número; `FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING`: el número de la app,
   a veces sin cuenta ni número; `CANCEL`/`ERROR`: se puede repetir).
4. En el servidor: canjea el código (`/oauth/access_token` con App ID +
   secreto), comprueba que el número sea de la WABA, lo registra
   (`/{phone}/register`) con el PIN que escribiste o uno generado si no estaba
   conectado, guarda las credenciales cifradas y registra el webhook (Cuenta
   de WhatsApp, Cuenta de mensajes y número). El `#100/2388339` que Meta da
   hoy en la Cuenta de WhatsApp no es fatal si la de mensajes respondió bien.
5. **Coexistencia**: el número **nunca** se registra (ya lo está en la app;
   registrarlo lo sacaría del teléfono) y no hay PIN. Si Meta no dijo la
   cuenta, se lee de la autorización (`debug_token`, solo si es de esta app y
   nombra una sola cuenta); si no dijo el número, el único de la cuenta o el
   único que Meta reporta en la app (`is_on_biz_app`). Si no se puede decidir,
   no se guarda nada. La conexión queda marcada «en coexistencia»: la tarjeta
   lo dice y «Desconectar» recuerda desconectarlo también en el teléfono.
6. **El webhook es de esta instancia** (spec 083): si la cuenta de WhatsApp
   seguía enviando sus webhooks a otro sitio (otra instancia o Vocero Cloud
   que la conectó antes, Nea 1.x, una agencia), el alta quita ese override y
   pone el suyo, como «Recuperar el webhook»: quien completó la ventana de
   Meta acaba de autorizar esta instancia. La tarjeta dice a qué host iban
   los mensajes. El guardado manual sigue respetando un override ajeno.

El **PIN generado** se muestra una sola vez: es la verificación en dos pasos
del número. Guárdalo; Vocero no lo almacena.

## Problemas frecuentes

| Síntoma | Causa probable |
|---|---|
| No aparece el botón | Falta alguna de las tres variables, o los IDs no son solo dígitos, o no se redesplegó |
| Diálogo nativo de Chrome «Iniciar sesión con facebook.com» | FedCM; Vocero ya lo apaga. Si lo ves, hay una versión vieja desplegada |
| «Meta no pudo completar la autorización» | `META_APP_SECRET` de otra app, o el código caducó (repite) |
| «Función no disponible» / `#2655111` | La app está en acceso estándar y el perfil no tiene rol en la app |
| Conectado, pero el webhook avisa de la Cuenta de mensajes | Meta no la reveló o el token no tiene acceso a ella: escribe su ID en el formulario manual y pulsa «Registrar en Meta» |
| Popup bloqueado | Permite ventanas emergentes para el dominio de la instancia |
| «Este socio aún no puede conectar números de dicha aplicación» | Versión anterior a 2.14.0 (abría la ventana sin `featureType`): actualiza |
| «Tu número todavía no puede conectarse» en la ventana de Meta | El número lleva poco tiempo en WhatsApp Business: úsalo unos días y repite |
| Lo que contesto desde el teléfono no llega a la bandeja | Falta suscribir `smb_message_echoes` en el webhook de la app |

En coexistencia el historial de chats anterior no se importa: el CRM empieza
con los mensajes nuevos.

---

¿Vas a conectar a tus clientes? Cómo venderles el sistema y entregarlo sin que
truene se aprende en la [VIBE Community](https://kevinbelier.cloud/comunidad).
