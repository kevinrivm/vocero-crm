/**
 * Self-test E2E de comportamiento — 066, «Conectar con Meta» (Embedded
 * Signup v4) (guion tests/e2e/us-embedded-signup.md).
 *
 * Dos partes:
 *   1. Por API contra el wa-mock: canje del `code`, número de la WABA,
 *      registro con PIN generado, credenciales, webhook en la cuenta de
 *      WhatsApp partida (2388339), en la de mensajes y en el número; un
 *      entrante que llega a la bandeja; y los caminos infelices sin tocar la
 *      conexión guardada.
 *   2. En el navegador: el botón de Ajustes → WhatsApp con un SDK de Meta
 *      falso (servido en lugar de connect.facebook.net) y el evento de sesión
 *      mandado desde un iframe servido como https://www.facebook.com, para
 *      que la tarjeta lo acepte por su origen como en producción.
 *
 * 081 — Si la instancia NO trae la app en el entorno (sin META_APP_ID o sin
 * META_EMBEDDED_CONFIG_ID), corre antes la parte 0: la tarjeta pide la app,
 * los caminos infelices de guardarla por API, y el dueño la guarda desde el
 * formulario en el navegador. Las partes 1 y 2 corren después con ESA app
 * (el canje usa el secreto guardado en Ajustes) y al final se quita.
 *
 * 082 — Coexistencia (el número vive en la app WhatsApp Business): por API,
 * el cierre sin cuenta ni número (la cuenta sale de `debug_token`, el número
 * de `is_on_biz_app`) sin `/register` ni PIN, la bandera guardada y conservada
 * al renovar el token a mano, un eco del teléfono en la bandeja y
 * `PARTNER_REMOVED` que pide reconectar; en el navegador, la ventana abierta
 * en la variante de coexistencia y su evento de cierre.
 *
 * Uso: node --env-file=.env scripts/e2e-embedded-signup.mjs
 * Requiere: app corriendo con WA_MOCK_ENABLED=true, META_GRAPH_BASE_URL al
 * wa-mock y BD migrada; con o sin META_APP_ID + META_EMBEDDED_CONFIG_ID.
 */
import { createHmac } from "node:crypto";
import { existsSync } from "node:fs";
import { chromium } from "playwright";

const BASE = process.env.APP_BASE_URL ?? "http://localhost:3000";
const locale = process.env.E2E_LOCALE === "pt-BR" ? "pt-BR" : "es";
const texto = (es, pt) => locale === "pt-BR" ? pt : es;
const EMAIL = process.env.E2E_EMAIL ?? "e2e@vocero.test";
const PASSWORD = process.env.E2E_PASSWORD ?? "password-e2e-123";

let cookie = "";
let failures = 0;
let checks = 0;

function ok(name, cond, extra = "") {
  checks++;
  if (cond) {
    console.log(`  ✓ ${name}`);
  } else {
    failures++;
    console.log(`  ✗ ${name}${extra ? ` — ${extra}` : ""}`);
  }
}

async function api(path, opts = {}) {
  const res = await fetch(`${BASE}${path}`, {
    ...opts,
    headers: {
      "content-type": "application/json",
      origin: BASE,
      ...(cookie ? { cookie } : {}),
      ...(opts.headers ?? {}),
    },
  });
  const setCookie = res.headers.getSetCookie?.() ?? [];
  if (setCookie.length) {
    cookie = setCookie.map((c) => c.split(";")[0]).join("; ");
  }
  let json = null;
  try {
    json = await res.clone().json();
  } catch {}
  return { res, json };
}

const n = Date.now().toString().slice(-8);
const WABA = `6${n}1`;
const MA = `6${n}2`;
const PN = `6${n}3`;
const PN_OTRO = `6${n}4`;
const WABA_VARIOS = `6${n}5`;
const WABA_UI = `6${n}6`;
const PN_UI = `6${n}7`;
// 082 — coexistencia
const WABA_COEX = `6${n}8`;
const PN_COEX = `6${n}9`;
const PN_COEX_OTRO = `5${n}1`;
const PN_MANUAL = `5${n}2`;
const WABA_COEX_UI = `5${n}3`;
const PN_COEX_UI = `5${n}4`;
// 081 — la app que el dueño guarda en Ajustes (sembrada en el wa-mock).
const APP_ID = `4${n}1`;
const CONFIG_ID = `4${n}2`;
const APP_SECRET = `secreto-ajustes-${n}`;
const APP_NAME = `App E2E ${n}`;
let modoAjustes = false;

const sembrar = (wabaId, numeros, extra = {}) =>
  api("/api/dev/wa-mock/embedded", {
    method: "POST",
    body: JSON.stringify({ wabaId, numeros, ...extra }),
  });
const esperar = (ms) => new Promise((r) => setTimeout(r, ms));
async function hasta(fn, ms = 20000) {
  const fin = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v || Date.now() > fin) return v;
    await esperar(400);
  }
}

/** 082 — Un evento de Meta al webhook de la instancia, firmado como Meta. */
async function webhookMeta(payload) {
  const cuerpo = JSON.stringify(payload);
  const secreto = process.env.META_APP_SECRET;
  const res = await fetch(`${BASE}/api/webhooks/wa/${process.env.META_WEBHOOK_VERIFY_TOKEN ?? ""}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(secreto
        ? { "x-hub-signature-256": `sha256=${createHmac("sha256", secreto).update(cuerpo).digest("hex")}` }
        : {}),
    },
    body: cuerpo,
  });
  return res.ok;
}
const avisoDeCuenta = (wabaId, value) => ({
  object: "whatsapp_business_account",
  entry: [{ id: wabaId, changes: [{ field: "account_update", value }] }],
});
const alta = (body, headers = {}) =>
  api("/api/settings/whatsapp/embedded", {
    method: "POST",
    body: JSON.stringify(body),
    headers,
  });
const conexion = async () => (await api("/api/settings/whatsapp")).json?.connection ?? null;

async function operador() {
  console.log("== Setup: operador ==");
  let su = await api("/api/auth/sign-up/email", {
    method: "POST",
    body: JSON.stringify({ email: EMAIL, password: PASSWORD, name: "Operador E2E" }),
  });
  if (!su.res.ok) {
    su = await api("/api/auth/sign-in/email", {
      method: "POST",
      body: JSON.stringify({ email: EMAIL, password: PASSWORD }),
    });
  }
  ok("registro o login del operador", su.res.ok, JSON.stringify(su.json));
}

const appApi = (method, body) =>
  api("/api/settings/whatsapp/embedded/app", {
    method,
    ...(body ? { body: JSON.stringify(body) } : {}),
  });

/** 081 — Parte 0, por API: sin app, la tarjeta la pide; guardar falla bien. */
async function ajustesPorApi() {
  console.log("\n== 081: sin app de Meta, la tarjeta la pide (CA-1) ==");
  const g = await api("/api/settings/whatsapp/embedded");
  ok(
    "GET 200 ready:false con el dominio a pegar en Meta",
    g.res.status === 200 && g.json?.ready === false && g.json?.canManage === true && g.json?.source === null && Boolean(g.json?.publicDomain),
    `${g.res.status} ${JSON.stringify(g.json)}`
  );
  const sinApp = await alta({ code: `es-code-sin-app-${n}`, wabaId: WABA, phoneNumberId: PN, pin: null });
  ok("el alta sin app responde 404", sinApp.res.status === 404, String(sinApp.res.status));

  await api("/api/dev/wa-mock/embedded", {
    method: "POST",
    body: JSON.stringify({ app: { appId: APP_ID, secret: APP_SECRET, name: APP_NAME } }),
  });

  console.log("\n== 081: guardar la app, caminos infelices ==");
  const mala = await appApi("PUT", { appId: APP_ID, configId: CONFIG_ID, appSecret: "no-es-el-secreto" });
  ok("secreto incorrecto → 422 meta_rechazo (CA-3)", mala.res.status === 422 && mala.json?.error?.code === "meta_rechazo", JSON.stringify(mala.json));
  ok("sin el secreto en el error", !JSON.stringify(mala.json ?? {}).includes("no-es-el-secreto"));
  ok("y no se guardó nada", (await api("/api/settings/whatsapp/embedded")).json?.ready === false);

  const letras = await appApi("PUT", { appId: "abc", configId: CONFIG_ID, appSecret: APP_SECRET });
  ok("App ID con letras → 422 de validación", letras.res.status === 422, String(letras.res.status));

  const sinSecreto = await appApi("PUT", { appId: APP_ID, configId: CONFIG_ID });
  ok("app nueva sin secreto → 422 falta_secreto", sinSecreto.json?.error?.code === "falta_secreto", JSON.stringify(sinSecreto.json));

  const caido = await appApi("PUT", { appId: `5${n}9`, configId: CONFIG_ID, appSecret: "cualquiera" });
  ok("Meta caído → se guarda sin verificar (CA-4)", caido.res.status === 200 && caido.json?.verified === false, JSON.stringify(caido.json));
  const conCaido = (await api("/api/settings/whatsapp/embedded")).json;
  ok("y la tarjeta ya tiene app (source org)", conCaido?.ready === true && conCaido?.source === "org" && conCaido?.verifiedAt === null, JSON.stringify(conCaido));

  const otroOrigen = await api("/api/settings/whatsapp/embedded/app", { method: "DELETE", headers: { origin: "https://evil.test" } });
  ok("quitarla desde otro origen → 403", otroOrigen.res.status === 403);
  const quitada = await appApi("DELETE");
  ok("DELETE la quita", quitada.res.ok && quitada.json?.app === null, JSON.stringify(quitada.json));
}

/** 081 — Parte 0, en el navegador: el dueño guarda la app en el formulario. */
async function ajustesEnElNavegador() {
  console.log("\n== 081: el dueño guarda la app desde Ajustes → WhatsApp ==");
  const browser = await abrirNavegador();
  try {
    const { page } = await paginaDeAjustes(browser);
    const form = page.getByRole("form", { name: texto("App de Meta", "App da Meta") });
    await form.waitFor();
    ok("sin app se ve el formulario y no el botón", (await form.isVisible()) && !(await page.getByRole("button", { name: texto("Conectar con Meta", "Conectar com a Meta") }).isVisible()));
    ok("con el dominio a pegar en Meta", (await form.textContent())?.includes(new URL(BASE).host) === true);
    await page.getByLabel("App ID").fill(APP_ID);
    await page.getByLabel("Configuration ID").fill(CONFIG_ID);
    await page.getByLabel(texto("Clave secreta de la app", "Chave secreta do app")).fill(APP_SECRET);
    await page.getByRole("button", { name: texto("Guardar app de Meta", "Salvar app da Meta") }).click();
    const aviso = page.getByRole("status").filter({ hasText: texto("App de Meta guardada y verificada.", "App da Meta salvo e verificado.") });
    await aviso.waitFor({ timeout: 30000 });
    ok("guarda y avisa que Meta la verificó (CA-2)", await aviso.isVisible());
    const boton = page.getByRole("button", { name: texto("Conectar con Meta", "Conectar com a Meta") });
    await boton.waitFor();
    ok("aparece el botón «Conectar con Meta»", await boton.isVisible());
    const linea = page.getByText(APP_NAME);
    ok("y la app en uso con su nombre de Meta", await linea.isVisible());
    ok("ni el secreto en la página", !(await page.content()).includes(APP_SECRET));
    await page.waitForFunction(() => window.__fb?.init !== null && window.__fb?.init !== undefined);
    const init = await page.evaluate(() => window.__fb.init);
    ok("FB.init con el App ID guardado", init?.appId === APP_ID, JSON.stringify(init));
  } catch (err) {
    ok("formulario del navegador sin excepciones", false, err instanceof Error ? err.message : String(err));
  } finally {
    await browser.close();
  }

  const g = (await api("/api/settings/whatsapp/embedded")).json;
  ok(
    "GET: source org, App y Config ID guardados, solo los últimos 4 del secreto",
    g?.source === "org" && g?.appId === APP_ID && g?.configId === CONFIG_ID && g?.secretLast4 === APP_SECRET.slice(-4) && Boolean(g?.verifiedAt),
    JSON.stringify(g)
  );
  ok("el GET nunca lleva el secreto (CA-6)", !JSON.stringify(g ?? {}).includes(APP_SECRET));

  const soloConfig = await appApi("PUT", { appId: APP_ID, configId: `${CONFIG_ID}0` });
  ok("cambiar solo el Configuration ID no pide el secreto (CA-9)", soloConfig.res.ok && soloConfig.json?.app?.configId === `${CONFIG_ID}0`, JSON.stringify(soloConfig.json));
  await appApi("PUT", { appId: APP_ID, configId: CONFIG_ID });
}

/** 081 — Al final: quitar la app deja la instancia como estaba. */
async function ajustesAlFinal() {
  console.log("\n== 081: quitar la app ==");
  const q = await appApi("DELETE");
  ok("DELETE responde sin app", q.res.ok && q.json?.app === null, JSON.stringify(q.json));
  const g = (await api("/api/settings/whatsapp/embedded")).json;
  ok("la tarjeta vuelve a pedir la app", g?.ready === false && g?.source === null, JSON.stringify(g));
  const c = await conexion();
  ok("el número conectado sigue conectado", c?.status === "connected", JSON.stringify(c));
}

async function porApi() {
  console.log("\n== La instancia ofrece «Conectar con Meta» (CA-1) ==");
  const cfg = await api("/api/settings/whatsapp/embedded");
  ok(
    "GET da App ID, Config ID y versión al dueño",
    cfg.res.status === 200 &&
      cfg.json?.canManage === true &&
      /^\d+$/.test(cfg.json?.appId ?? "") &&
      /^\d+$/.test(cfg.json?.configId ?? "") &&
      /^v\d+/.test(cfg.json?.graphVersion ?? ""),
    `${cfg.res.status} ${JSON.stringify(cfg.json)}`
  );
  // 081: el GET puede llevar `secretLast4` (de la fila), nunca el valor.
  const cfgTexto = JSON.stringify(cfg.json ?? {});
  ok(
    "y nunca el secreto",
    !cfgTexto.includes(APP_SECRET) &&
      !(process.env.META_APP_SECRET && cfgTexto.includes(process.env.META_APP_SECRET)) &&
      !("secret" in (cfg.json ?? {})) &&
      !("appSecret" in (cfg.json ?? {}))
  );

  console.log("\n== Alta: cuenta partida, número nuevo, PIN generado ==");
  await sembrar(WABA, [
    { id: PN_OTRO, display_phone_number: "+51 900 000 001", status: "CONNECTED" },
    { id: PN, display_phone_number: "+51 999 888 777", verified_name: "AvisaPe E2E" },
  ]);
  // La cuenta de WhatsApp ya partida: rechaza subscribed_apps con 2388339 y
  // revela su Cuenta de mensajes.
  await api("/api/dev/wa-mock/cuenta-de-mensajes", {
    method: "POST",
    body: JSON.stringify({
      wabaId: WABA,
      messagingAccountId: MA,
      descubrible: true,
      rechazaSuscripcion: true,
    }),
  });
  const code = `es-code-${n}`;
  const r = await alta({ code, wabaId: WABA, phoneNumberId: PN, pin: null });
  ok("POST responde 200 conectado", r.res.status === 200 && r.json?.connected === true, `${r.res.status} ${JSON.stringify(r.json)}`);
  ok("devuelve el número y la cuenta de mensajes", r.json?.phoneNumberId === PN && r.json?.messagingAccountId === MA && r.json?.displayPhoneNumber === "+51 999 888 777", JSON.stringify(r.json));
  ok("registró el número con un PIN generado de 6 dígitos", r.json?.registered === true && /^\d{6}$/.test(r.json?.generatedPin ?? ""));
  ok(
    "2388339 en la cuenta de WhatsApp no tumbó el webhook (CA-6)",
    r.json?.webhook?.ok === true && r.json?.webhook?.messagingAccount?.ok === true,
    JSON.stringify(r.json?.webhook)
  );
  ok("la respuesta no lleva el token ni el code", !JSON.stringify(r.json ?? {}).includes("EAAG") && !JSON.stringify(r.json ?? {}).includes(code));

  const mock = (await api("/api/dev/wa-mock/embedded")).json;
  ok("«Meta» recibió el registro con ese PIN", mock?.registrations?.[PN] === r.json?.generatedPin, JSON.stringify(mock?.registrations));
  ok("el número que ya estaba conectado no se registró", !mock?.registrations?.[PN_OTRO]);

  const c = await conexion();
  ok(
    "la conexión quedó guardada con los IDs del popup (CA-5)",
    c?.wabaId === WABA && c?.phoneNumberId === PN && c?.messagingAccountId === MA && c?.status === "connected",
    JSON.stringify(c)
  );
  ok("el token guardado es el del canje (últimos 4)", c?.tokenLast4 === `EAAG-embedded-${code}`.slice(-4), c?.tokenLast4);

  const hooks = (await api("/api/dev/wa-mock/webhooks")).json ?? {};
  ok(
    "override de esta instancia en la Cuenta de mensajes",
    String(hooks.wabaSubscriptions?.[MA]?.overrideCallbackUri ?? "").includes("/api/webhooks/wa/"),
    JSON.stringify(hooks.wabaSubscriptions?.[MA])
  );
  ok("override en el número", String(hooks.phoneWebhooks?.[PN] ?? "").includes("/api/webhooks/wa/"));

  console.log("\n== Un mensaje real entra por el número conectado ==");
  const tel = `51955${n.slice(-6)}`;
  const texto = `Hola desde el Embedded Signup ${n}`;
  const inbound = await api("/api/dev/wa-mock/inbound", {
    method: "POST",
    body: JSON.stringify({ phoneNumberId: PN, from: tel, name: `Cliente ES ${n}`, text: texto }),
  });
  ok("el webhook lo acepta", inbound.res.ok, JSON.stringify(inbound.json));
  let encontrado = false;
  for (let i = 0; i < 20 && !encontrado; i++) {
    await new Promise((res) => setTimeout(res, 500));
    const lista = (await api(`/api/contacts?q=${encodeURIComponent(`Cliente ES ${n}`)}`)).json?.contacts ?? [];
    encontrado = lista.length > 0;
  }
  ok("el contacto aparece en el CRM", encontrado);

  console.log("\n== Caminos infelices: nada se guarda ==");
  const repetido = await alta({ code, wabaId: WABA, phoneNumberId: PN, pin: null });
  ok("el mismo code otra vez → 422 exchange_failed", repetido.res.status === 422 && repetido.json?.error?.code === "exchange_failed", JSON.stringify(repetido.json));
  ok("sin el secreto en el mensaje", !JSON.stringify(repetido.json ?? {}).includes(process.env.META_APP_SECRET ?? "@@sin@@"));
  ok("ni el de Ajustes", !JSON.stringify(repetido.json ?? {}).includes(APP_SECRET));

  await sembrar(WABA_VARIOS, [
    { id: `7${n}1`, display_phone_number: "+51 911 111 111" },
    { id: `7${n}2`, display_phone_number: "+51 922 222 222" },
  ]);
  const varios = await alta({ code: `es-code-varios-${n}`, wabaId: WABA_VARIOS, phoneNumberId: null, pin: null });
  ok("WABA con varios números y sin phone_number_id → 422 varios_numeros", varios.json?.error?.code === "varios_numeros", JSON.stringify(varios.json));

  const ajeno = await alta({ code: `es-code-ajeno-${n}`, wabaId: WABA, phoneNumberId: `8${n}9`, pin: null });
  ok("un número que no es de la WABA → asset_mismatch", ajeno.json?.error?.code === "asset_mismatch", JSON.stringify(ajeno.json));

  await sembrar(WABA_VARIOS, [{ id: `7${n}3`, display_phone_number: "+51 933 333 333" }]);
  const pinMalo = await alta({ code: `es-code-pin-${n}`, wabaId: WABA_VARIOS, phoneNumberId: `7${n}3`, pin: "000000" });
  ok("un PIN que Meta no acepta → registration_failed", pinMalo.json?.error?.code === "registration_failed", JSON.stringify(pinMalo.json));

  const origen = await alta({ code: `es-code-x-${n}`, wabaId: WABA, phoneNumberId: PN, pin: null }, { origin: "https://evil.test" });
  ok("desde otro origen → 403", origen.res.status === 403 && origen.json?.error?.code === "invalid_origin");

  const despues = await conexion();
  ok("la conexión sigue siendo la buena", despues?.phoneNumberId === PN && despues?.tokenLast4 === c?.tokenLast4, JSON.stringify(despues));
}

async function coexistenciaPorApi() {
  console.log("\n== 082: el número que vive en la app WhatsApp Business ==");
  // Dos números en la cuenta; solo uno vive en la app. Meta cierra sin decir
  // ni la cuenta ni el número: la cuenta sale de debug_token.
  await sembrar(
    WABA_COEX,
    [
      { id: PN_COEX_OTRO, display_phone_number: "+52 55 1111 2222", is_on_biz_app: false },
      { id: PN_COEX, display_phone_number: "+52 1 462 000 0001", verified_name: "Coex E2E", is_on_biz_app: true },
    ],
    { cuentasAutorizadas: [WABA_COEX] }
  );
  // 083 — La cuenta llega con el override que dejó otra instancia con OTRA
  // app de Meta: el override es por app, así que no desvía lo nuestro.
  const OVERRIDE_AJENO = "https://otra-instancia.ejemplo.test/api/webhooks/wa/segmento-ajeno";
  await fetch(`${BASE}/api/dev/wa-mock/graph/v25.0/${WABA_COEX}/subscribed_apps`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer EAAG-app-otraapp-x" },
    body: JSON.stringify({ override_callback_uri: OVERRIDE_AJENO, verify_token: "segmento-ajeno" }),
  });
  const r = await alta({
    code: `es-code-coex-${n}`,
    wabaId: null,
    phoneNumberId: null,
    pin: "123456",
    coexistence: true,
  });
  ok("POST de coexistencia responde 200", r.res.status === 200 && r.json?.connected === true, `${r.res.status} ${JSON.stringify(r.json)}`);
  ok(
    "dedujo la cuenta y el número que vive en la app",
    r.json?.wabaId === WABA_COEX && r.json?.phoneNumberId === PN_COEX,
    JSON.stringify(r.json)
  );
  ok(
    "no registró el número ni dio PIN (aunque se mandó uno)",
    r.json?.registered === false && r.json?.coexistence === true && !("generatedPin" in (r.json ?? {})),
    JSON.stringify(r.json)
  );
  const mock = (await api("/api/dev/wa-mock/embedded")).json;
  ok("«Meta» no recibió ningún /register de ese número", !mock?.registrations?.[PN_COEX], JSON.stringify(mock?.registrations));
  let c = await conexion();
  ok(
    "la conexión quedó guardada con la bandera",
    c?.phoneNumberId === PN_COEX && c?.wabaId === WABA_COEX && c?.coexistencia === true && c?.status === "connected",
    JSON.stringify(c)
  );
  const hooks = (await api("/api/dev/wa-mock/webhooks")).json ?? {};
  ok("override en el número de la app", String(hooks.phoneWebhooks?.[PN_COEX] ?? "").includes("/api/webhooks/wa/"));
  ok(
    "083: el override de OTRA app no cuenta: webhook puesto y nada que recuperar",
    r.json?.webhook?.ok === true && !r.json?.webhook?.skipped && !r.json?.webhook?.recuperadoDe,
    JSON.stringify(r.json?.webhook)
  );

  console.log("\n== 082: lo que se contesta desde el teléfono llega a la bandeja ==");
  const tel = `52146${n.slice(-8)}`;
  const nombre = `Cliente Coex ${n}`;
  await api("/api/dev/wa-mock/inbound", {
    method: "POST",
    body: JSON.stringify({ phoneNumberId: PN_COEX, from: tel, name: nombre, text: `Hola coex ${n}` }),
  });
  const conv = await hasta(async () =>
    ((await api("/api/conversations")).json?.conversations ?? []).find((x) => x.contact?.name === nombre)
  );
  ok("el entrante crea la conversación", Boolean(conv));
  const textoEco = `Te contesto desde el teléfono ${n}`;
  const eco = await api("/api/dev/wa-mock/echo", {
    method: "POST",
    body: JSON.stringify({ phoneNumberId: PN_COEX, to: tel, text: textoEco, timestamp: Math.floor(Date.now() / 1000) + 5 }),
  });
  ok("el eco del teléfono entra por el webhook", eco.res.ok, JSON.stringify(eco.json));
  const visto = conv
    ? await hasta(async () =>
        ((await api(`/api/conversations/${conv.id}/messages`)).json?.messages ?? []).find((m) => m.text === textoEco)
      )
    : null;
  ok("y aparece en la conversación como saliente manual", visto?.direction === "out" && visto?.origin === "manual", JSON.stringify(visto));

  console.log("\n== 082: Meta avisa que el número se desconectó desde la app ==");
  ok(
    "un aviso de otra cuenta se acepta",
    await webhookMeta(avisoDeCuenta(`9${n}9`, { event: "PARTNER_REMOVED", phone_number: "5214620000001" }))
  );
  await esperar(1500);
  c = await conexion();
  ok("y no cambia nada", c?.status === "connected", JSON.stringify(c));
  ok(
    "PARTNER_REMOVED de esta cuenta se acepta",
    await webhookMeta(
      avisoDeCuenta(WABA_COEX, {
        event: "PARTNER_REMOVED",
        phone_number: "524620000001",
        disconnection_info: { reason: "USER_INITIATED" },
      })
    )
  );
  c = await hasta(async () => {
    const x = await conexion();
    return x?.status === "reconnect_required" ? x : null;
  });
  ok("la conexión pasa a «hay que reconectar»", c?.status === "reconnect_required", JSON.stringify(c));

  console.log("\n== 082: renovar el token a mano conserva la bandera ==");
  const put = await api("/api/settings/whatsapp", {
    method: "PUT",
    body: JSON.stringify({ wabaId: WABA_COEX, phoneNumberId: PN_COEX, token: `EAAG-manual-coex-${n}` }),
  });
  ok("PUT del mismo número responde 200", put.res.ok, JSON.stringify(put.json));
  c = await conexion();
  ok("sigue en coexistencia y vuelve a «conectado»", c?.coexistencia === true && c?.phoneNumberId === PN_COEX && c?.status === "connected", JSON.stringify(c));

  console.log("\n== 082: guardar otro número a mano apaga la bandera ==");
  const otro = await api("/api/settings/whatsapp", {
    method: "PUT",
    body: JSON.stringify({ wabaId: WABA_COEX, phoneNumberId: PN_MANUAL, token: `EAAG-manual-otro-${n}` }),
  });
  ok("PUT de otro número responde 200", otro.res.ok, JSON.stringify(otro.json));
  c = await conexion();
  ok(
    "conectado y sin coexistencia",
    c?.status === "connected" && c?.phoneNumberId === PN_MANUAL && c?.coexistencia === false,
    JSON.stringify(c)
  );

  const sinCuenta = await alta({ code: `es-code-sin-cuenta-${n}`, wabaId: null, phoneNumberId: PN, pin: null });
  ok("sin cuenta y sin coexistencia → 422", sinCuenta.res.status === 422, JSON.stringify(sinCuenta.json));
}

/**
 * El SDK de Meta falso: `FB.login` abre un iframe en https://www.facebook.com
 * (servido por el arnés) que manda el evento de sesión al padre, y después
 * entrega el `code`, en el orden contrario al del alta por API.
 */
const SDK_FALSO = (code) => `
  window.__fb = { init: null, login: null };
  window.FB = {
    init(o) { window.__fb.init = o; },
    login(cb, o) {
      window.__fb.login = o;
      const f = document.createElement("iframe");
      f.style.display = "none";
      f.src = "https://www.facebook.com/__vocero_e2e_es";
      document.body.appendChild(f);
      setTimeout(() => cb({ authResponse: { code: "${code}" } }), 800);
    },
  };
`;
const IFRAME_DE_META = (event, data) => `<!doctype html><script>
  parent.postMessage(JSON.stringify({
    type: "WA_EMBEDDED_SIGNUP",
    event: ${JSON.stringify(event)},
    data: ${JSON.stringify(data)}
  }), "*");
</script>`;
const ALTA_NORMAL = {
  code: `es-code-ui-${n}`,
  iframe: IFRAME_DE_META("FINISH", { waba_id: WABA_UI, phone_number_id: PN_UI }),
};
// 082 — Meta cierra la variante de la app con la cuenta y sin número.
const ALTA_COEX = {
  code: `es-code-ui-coex-${n}`,
  iframe: IFRAME_DE_META("FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING", { waba_id: WABA_COEX_UI }),
};

async function abrirNavegador() {
  const candidatos = [
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
  ];
  try {
    return await chromium.launch();
  } catch {
    const executablePath = candidatos.find((p) => existsSync(p));
    return chromium.launch(executablePath ? { executablePath } : {});
  }
}

/** Una pestaña con sesión en Ajustes → WhatsApp, con el SDK de Meta falso. */
async function paginaDeAjustes(browser, alta = ALTA_NORMAL) {
  const ctx = await browser.newContext();
  await ctx.addCookies([{ name: "vocero-locale", value: locale, url: BASE }]);
  await ctx.route("**/api/events*", (route) => route.abort());
  await ctx.route("https://connect.facebook.net/**", (route) =>
    route.fulfill({ contentType: "application/javascript", body: SDK_FALSO(alta.code) })
  );
  await ctx.route("https://www.facebook.com/__vocero_e2e_es", (route) =>
    route.fulfill({ contentType: "text/html", body: alta.iframe })
  );
  ctx.setDefaultNavigationTimeout(120000);
  ctx.setDefaultTimeout(Number(process.env.E2E_TIMEOUT_MS) || 30000);
  const login = await ctx.request.post(`${BASE}/api/auth/sign-in/email`, {
    headers: { origin: BASE },
    data: { email: EMAIL, password: PASSWORD },
  });
  ok("login en el navegador", login.ok());
  const page = await ctx.newPage();
  await page.goto(`${BASE}/settings/whatsapp`, { waitUntil: "domcontentloaded" });
  return { ctx, page };
}

async function enElNavegador() {
  console.log("\n== En el navegador: el botón «Conectar con Meta» ==");
  await sembrar(WABA_UI, [{ id: PN_UI, display_phone_number: "+51 977 777 777", verified_name: "Negocio UI" }]);

  const browser = await abrirNavegador();
  try {
    // 082 — Primero la variante de la app: sin PIN, con la bandera.
    console.log("\n== 082 en el navegador: la ventana cierra con la app WhatsApp Business ==");
    await sembrar(WABA_COEX_UI, [
      { id: PN_COEX_UI, display_phone_number: "+52 1 462 000 0002", verified_name: "Coex UI", is_on_biz_app: true },
    ]);
    // 083 — la cuenta venía de otra instancia con la MISMA app de Meta: su
    // override sí desvía lo nuestro; el alta lo quita y la tarjeta lo dice.
    const appDelAlta = modoAjustes ? APP_ID : (process.env.META_APP_ID ?? "");
    const hostAnterior = "otra-ui.ejemplo.test";
    await fetch(`${BASE}/api/dev/wa-mock/graph/v25.0/${WABA_COEX_UI}/subscribed_apps`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer EAAG-app-${appDelAlta}-x` },
      body: JSON.stringify({ override_callback_uri: `https://${hostAnterior}/api/webhooks/wa/secreto-ui` }),
    });
    const coex = await paginaDeAjustes(browser, ALTA_COEX);
    const botonCoex = coex.page.getByRole("button", { name: texto("Conectar con Meta", "Conectar com a Meta") });
    await botonCoex.waitFor();
    await coex.page.getByText(texto("Si conectas el número de tu app WhatsApp Business", "Se você conectar o número do seu app WhatsApp Business")).waitFor();
    ok("la tarjeta explica qué cambia en la app", true);
    await coex.page.waitForFunction(() => window.__fb?.init !== null && window.__fb?.init !== undefined);
    await botonCoex.click();
    const exitoCoex = coex.page.getByRole("status").filter({ hasText: "Conectado +52 1 462 000 0002" });
    await exitoCoex.waitFor({ timeout: 60000 });
    const textoCoex = (await exitoCoex.textContent()) ?? "";
    ok("termina y dice que sigue en la app del teléfono", textoCoex.includes(texto("Sigue funcionando en la app WhatsApp Business", "Continua funcionando no app WhatsApp Business")), textoCoex);
    ok("sin PIN que mostrar", !textoCoex.includes(texto("PIN de verificación", "PIN da verificação")), textoCoex);
    ok(
      "083: avisa que los mensajes iban a la otra instancia y ahora llegan aquí",
      textoCoex.includes(`${texto("mandaba los mensajes a", "enviava as mensagens para")} ${hostAnterior}`) &&
        !textoCoex.includes("secreto-ui"),
      textoCoex
    );
    const hooksUi = (await api("/api/dev/wa-mock/webhooks")).json ?? {};
    ok(
      "083: y quitó ese override de la cuenta",
      hooksUi.wabaSubscriptions?.[WABA_COEX_UI] !== undefined && !hooksUi.wabaSubscriptions[WABA_COEX_UI].overrideCallbackUri,
      JSON.stringify(hooksUi.wabaSubscriptions?.[WABA_COEX_UI])
    );
    const opcionesCoex = await coex.page.evaluate(() => window.__fb.login);
    ok(
      "FB.login abre la variante de coexistencia",
      opcionesCoex?.extras?.featureType === "whatsapp_business_app_onboarding" &&
        opcionesCoex?.extras?.sessionInfoVersion === "3",
      JSON.stringify(opcionesCoex?.extras)
    );
    await coex.page.getByText(texto("Funciona junto con la app WhatsApp Business de tu teléfono", "Funciona junto com o app WhatsApp Business do seu celular")).waitFor();
    ok("la tarjeta del número lo dice", true);
    const cCoex = await conexion();
    ok("guardada en coexistencia", cCoex?.phoneNumberId === PN_COEX_UI && cCoex?.coexistencia === true, JSON.stringify(cCoex));
    const mockCoex = (await api("/api/dev/wa-mock/embedded")).json;
    ok("sin /register", !mockCoex?.registrations?.[PN_COEX_UI]);
    await coex.page.getByRole("button", { name: "Desconectar" }).first().click();
    await coex.page.getByText(texto("Desconéctalo también en tu teléfono", "Desconecte o número também no celular")).waitFor();
    ok("«Desconectar» avisa de desconectarlo también en el teléfono", true);
    await coex.ctx.close();

    console.log("\n== En el navegador: un número nuevo ==");
    const { page } = await paginaDeAjustes(browser);
    const boton = page.getByRole("button", { name: texto("Conectar con Meta", "Conectar com a Meta") });
    await boton.waitFor();
    ok("idioma del documento y SDK", await page.locator("html").getAttribute("lang") === locale && await page.locator(`script[src*="connect.facebook.net/${locale === "pt-BR" ? "pt_BR" : "es_LA"}/"]`).count() === 1);
    ok("la tarjeta y el botón aparecen", await boton.isVisible());
    await page.waitForFunction(() => window.__fb?.init !== null && window.__fb?.init !== undefined);
    const init = await page.evaluate(() => window.__fb.init);
    ok("FB.init con el App ID, la versión y fedCM: false", /^\d+$/.test(init?.appId ?? "") && (!modoAjustes || init?.appId === APP_ID) && init?.fedCM === false && /^v\d+/.test(init?.version ?? ""), JSON.stringify(init));

    await boton.click();
    const exito = page.getByRole("status").filter({ hasText: "Conectado +51 977 777 777" });
    await exito.waitFor({ timeout: 60000 });
    ok("el alta termina y lo dice en la tarjeta", await exito.isVisible());
    const opciones = await page.evaluate(() => window.__fb.login);
    ok(
      "FB.login con config_id, code y extras v4",
      /^\d+$/.test(opciones?.config_id ?? "") &&
        (!modoAjustes || opciones?.config_id === CONFIG_ID) &&
        opciones?.response_type === "code" &&
        opciones?.override_default_response_type === true &&
        opciones?.extras?.version === "v4",
      JSON.stringify(opciones)
    );
    ok("muestra el PIN generado una vez", /\d{6}/.test((await exito.textContent()) ?? ""));
    await page.getByText("Número conectado: +51 977 777 777").waitFor();
    ok("el banner de conexión se actualiza sin recargar", true);
    const c = await conexion();
    ok("y la conexión guardada es la del popup", c?.phoneNumberId === PN_UI && c?.wabaId === WABA_UI, JSON.stringify(c));
    ok("reconectar por el camino normal apaga la coexistencia (082)", c?.coexistencia === false, JSON.stringify(c));
  } catch (err) {
    ok("flujo del navegador sin excepciones", false, err instanceof Error ? err.message : String(err));
  } finally {
    await browser.close();
  }
}

try {
  await operador();
  modoAjustes = (await api("/api/settings/whatsapp/embedded")).json?.ready === false;
  console.log(modoAjustes ? "\n(081) La instancia no trae la app: se configura desde Ajustes" : "\n(066) La app sale del entorno");
  if (modoAjustes) {
    await ajustesPorApi();
    await ajustesEnElNavegador();
  }
  await porApi();
  await coexistenciaPorApi();
  await enElNavegador();
  if (modoAjustes) await ajustesAlFinal();
} catch (err) {
  ok("sin excepciones", false, err instanceof Error ? err.stack : String(err));
}
console.log(`\n${checks - failures}/${checks} checks en verde`);
process.exit(failures ? 1 : 0);
