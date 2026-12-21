# Guion E2E — 066: «Conectar con Meta» (Embedded Signup v4)

> Automatizado en `scripts/e2e-embedded-signup.mjs`:
> `pnpm test:e2e:embedded-signup` con la app viva y el wa-mock encendido.
> Con `META_APP_ID` + `META_EMBEDDED_CONFIG_ID` en el entorno corre solo las
> partes 1 y 2 (60 checks, la app sale del entorno). Sin ellas corre además la
> parte 0 de la 081 (85 checks): la app se guarda desde Ajustes. Desde la
> 082 las dos partes incluyen la coexistencia.

## Parte 0 — 081: la app de Meta desde Ajustes (sin app en el entorno)

El wa-mock siembra una app (`app: { appId, secret, name }` en
`POST /api/dev/wa-mock/embedded`), responde el token de app
(`grant_type=client_credentials`) y `GET /{appId}` con su nombre; un App ID
que empieza en 5 imita a Meta caído (503).

1. `GET /api/settings/whatsapp/embedded` sin app.
   ✅ 200 `ready:false`, `source:null`, con el dominio a pegar en Meta.
   ✅ El alta (`POST`) responde 404.
2. `PUT …/embedded/app` con un secreto que no es → 422 `meta_rechazo`, sin el
   secreto en el error y sin guardar nada.
3. App ID con letras → 422; app nueva sin secreto → 422 `falta_secreto`.
4. App ID 5… (Meta caído) → 200 `verified:false` y la tarjeta ya tiene app.
5. `DELETE` desde otro origen → 403; desde la instancia, la quita.
6. En el navegador: sin app se ve el formulario (con el dominio) y no el
   botón. Se llenan App ID, Configuration ID y clave y se guarda.
   ✅ «App de Meta guardada y verificada», aparece «Conectar con Meta» con
   el nombre de la app; el secreto no está en la página; `FB.init` usa el
   App ID guardado.
7. `GET`: `source:org`, los IDs guardados y solo los últimos 4 del secreto.
8. Cambiar solo el Configuration ID sin mandar el secreto → 200.

Las partes 1 y 2 corren con esa app (el canje usa el secreto guardado). Al
final, `DELETE` la quita: la tarjeta vuelve a pedirla y el número sigue
conectado.

El wa-mock imita lo que Meta hace después del popup: canjea un `code` una sola
vez (`oauth/access_token`, exige el secreto de la app), lista los números de
la WABA que el arnés siembra (`POST /api/dev/wa-mock/embedded`) y registra el
número (`{phone}/register`; el PIN `000000` imita un PIN que no coincide). La
cuenta de WhatsApp se parte con `rechazaSuscripcion` para que `subscribed_apps`
responda `#100/2388339`, como desde el 28-oct-2026.

## Por API

1. `GET /api/settings/whatsapp/embedded` como dueño.
   ✅ App ID, Config ID y versión; nunca el secreto.
2. `POST` con el `code`, la WABA partida y el número nuevo, sin PIN.
   ✅ 200 conectado, Cuenta de mensajes descubierta, PIN generado de 6
   dígitos, webhook `ok` pese al 2388339, sin token ni `code` en la respuesta.
   ✅ «Meta» registró el número con ese PIN; el otro número (ya conectado) no.
   ✅ La conexión guardada tiene la WABA, el número y la Cuenta de mensajes.
   ✅ Override de la instancia en la Cuenta de mensajes y en el número.
3. Un entrante al número conectado.
   ✅ El contacto aparece en el CRM.

## Caminos infelices (la conexión buena no cambia)

4. El mismo `code` otra vez → 422 `exchange_failed`, sin el secreto.
5. WABA con varios números y sin `phone_number_id` → 422 `varios_numeros`.
6. Un número que no es de la WABA → 422 `asset_mismatch`.
7. PIN que Meta no acepta → 422 `registration_failed`.
8. Desde otro origen → 403 `invalid_origin`.

## 082 — Coexistencia (el número vive en la app WhatsApp Business)

El wa-mock siembra números con `is_on_biz_app`, las cuentas que «autorizó» la
persona (`cuentasAutorizadas`, lo que devuelve `debug_token`) y responde
`GET /{phone}?fields=is_on_biz_app` y `GET debug_token`.

9. `POST` con `coexistence: true`, sin cuenta ni número y con un PIN; la
   cuenta llega con el override de otra instancia (083).
   ✅ El override ajeno de la cuenta se quita y la respuesta trae
   `webhook.recuperadoDe` con solo el host; la tarjeta del navegador lo dice.
   ✅ 200: la cuenta sale de `debug_token`, el número es el único de la app.
   ✅ `registered:false`, sin `generatedPin` y sin ningún `/register`.
   ✅ La conexión guarda `coexistencia: true`; override en el número.
10. Un entrante y luego un eco del teléfono (`/api/dev/wa-mock/echo`).
    ✅ El eco aparece en la conversación como saliente manual.
11. `account_update` `PARTNER_REMOVED` firmado al webhook.
    ✅ De otra cuenta: no cambia nada.
    ✅ De esta cuenta y este número: «hay que reconectar».
12. `PUT` manual del mismo número: vuelve a «conectado» y conserva la bandera.
    `PUT` de otro número: la apaga.
13. Sin cuenta y sin coexistencia → 422.

## En el navegador

**082 primero**: el iframe cierra con
`FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING` y solo la cuenta.
✅ La tarjeta explica qué cambia en la app; `FB.login` lleva
`featureType: "whatsapp_business_app_onboarding"` y `sessionInfoVersion: "3"`;
«Conectado … Sigue funcionando en la app WhatsApp Business», sin PIN; la
tarjeta del número dice que funciona junto con la app; sin `/register`;
«Desconectar» avisa de desconectarlo también en el teléfono. Después el número
nuevo (abajo) apaga la bandera.

El arnés sirve un SDK de Meta falso en lugar de `connect.facebook.net` y un
iframe en `https://www.facebook.com/…` que manda el evento de sesión, para que
la tarjeta lo acepte por su origen como en producción.

9. Abrir Ajustes → WhatsApp.
   ✅ Aparece la tarjeta y el botón «Conectar con Meta».
   ✅ `FB.init` con el App ID, la versión y `fedCM: false`.
10. Pulsar el botón.
    ✅ `FB.login` con `config_id`, `response_type: "code"`,
    `override_default_response_type: true` y `extras.version: "v4"`.
    ✅ La tarjeta dice «Conectado …» y muestra el PIN generado una vez.
    ✅ El banner de conexión se actualiza sin recargar.

## Sin configuración (pruebas unitarias)

Sin cualquiera de las tres variables, `GET` y `POST` responden 404 y la tarjeta
no se dibuja: `tests/unit/embedded-signup.test.ts`.
