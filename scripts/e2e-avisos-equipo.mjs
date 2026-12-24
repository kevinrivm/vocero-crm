/**
 * Self-test E2E de comportamiento — 086: avisos al equipo por WhatsApp.
 *
 * Conduce la app real con el wa-mock. Nadie espera quince minutos: el guion
 * mueve horas en la base y corre vueltas con `POST /api/dev/avisos-equipo-tick`.
 * El barrido de cada minuto sigue vivo: por eso se cuenta lo que quedó en la
 * base y en el wa-mock, y no lo que dice cada vuelta.
 *
 * Uso (ver tests/e2e/us-avisos-equipo.md):
 *   node --env-file=.env scripts/e2e-avisos-equipo.mjs
 * `CAPTURAS=<carpeta>` guarda las pantallas. Sale con código 1 si algo falla.
 */
import { mkdirSync } from "node:fs";
import path from "node:path";
import { chromium } from "playwright";
import postgres from "postgres";

const BASE = process.env.APP_BASE_URL ?? "http://localhost:3000";
const RUTA = "/api/settings/team-alerts";
const PN = "PN-E2E-1";
const WABA = "WABA-E2E";
const RUN = Date.now().toString(36).slice(-6);
const DIGITOS = String(Date.now() % 1_000_000).padStart(6, "0");
const EMAIL = "e2e@vocero.test";
const PASSWORD = "password-e2e-123";
const MIN = 60_000;
const EQUIPO = [`5255${DIGITOS}01`, `5255${DIGITOS}02`];

if (!process.env.DATABASE_URL) {
  console.error("Falta DATABASE_URL: este guion mueve horas en la base.");
  process.exit(2);
}
const sql = postgres(process.env.DATABASE_URL, { max: 2, onnotice: () => {} });

let cookie = "";
let checks = 0;
let failures = 0;
function ok(name, cond, extra = "") {
  checks++;
  if (cond) console.log(`  OK  ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}${extra ? ` — ${extra}` : ""}`);
  }
}
const ver = (x) => JSON.stringify(x);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function hasta(cond, ms = 15000) {
  const fin = Date.now() + ms;
  for (;;) {
    const v = await cond();
    if (v) return v;
    if (Date.now() > fin) return null;
    await sleep(150);
  }
}

async function pedir(ruta, { method = "GET", body, headers = {} } = {}) {
  const res = await fetch(`${BASE}${ruta}`, {
    method,
    headers: { "content-type": "application/json", origin: BASE, ...headers },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    redirect: "manual",
  });
  const texto = await res.text();
  let json = null;
  try {
    json = texto ? JSON.parse(texto) : null;
  } catch {}
  return { res, status: res.status, json, texto };
}
const cookieDe = (r) => (r.res.headers.getSetCookie?.() ?? []).map((c) => c.split(";")[0]).join("; ");
const api = (ruta, opts = {}) => pedir(ruta, { ...opts, headers: { cookie: opts.cookie ?? cookie } });
const bot = (ruta, opts = {}) => pedir(ruta, { ...opts, headers: { "x-api-key": process.env.BOT_API_KEY ?? "" } });

async function vuelta(now = new Date()) {
  const r = await pedir("/api/dev/avisos-equipo-tick", { method: "POST", body: { now: now.toISOString() } });
  if (r.status !== 200) throw new Error(`avisos-equipo-tick ${r.status}: ${r.texto}`);
  // El barrido del minuto pudo reclamar la fila antes que esta vuelta: se espera a que acabe.
  await hasta(async () => (await sql`select 1 from team_alert where status = 'enviando' limit 1`).length === 0);
  return r.json;
}

let n = 0;
async function escribe(nombre, texto, tel = `52155${DIGITOS}${String(++n + 10)}`) {
  const waMessageId = `wamid.aviso.${RUN}.${++n}`;
  const r = await pedir("/api/dev/wa-mock/inbound", { method: "POST", body: { phoneNumberId: PN, from: tel, name: `${nombre} ${RUN}`, text: texto, waMessageId } });
  if (!r.res.ok) throw new Error(`inbound ${r.status}: ${r.texto}`);
  const m = await hasta(async () => (await sql`select conversation_id from message where wa_message_id = ${waMessageId}`)[0]);
  if (!m) throw new Error(`el entrante ${waMessageId} no llegó a la base`);
  return { cv: m.conversation_id, tel };
}
const traspasa = (cv, motivo = "cliente", hace = 1000) =>
  sql`update conversation set handoff_at = ${new Date(Date.now() - hace)}, handoff_reason = ${motivo}, ai_enabled = false where id = ${cv}`;
const filas = (cv) => sql`select * from team_alert where conversation_id = ${cv} order by created_at, phone`;
const salieron = async () => (await pedir("/api/dev/wa-mock/outbox")).json.outbox.filter((m) => EQUIPO.includes(m.to));

let ajustes = { enabled: true, phones: EQUIPO, templateId: null, onHandoff: true, onWaiting: true, onBooking: true, includeExcerpt: false };
const guardar = (cambio = {}) => api(RUTA, { method: "PUT", body: { ...ajustes, ...cambio } });
async function fijar(cambio) {
  ajustes = { ...ajustes, ...cambio };
  const r = await guardar();
  if (r.status !== 200) throw new Error(`no guardó: ${r.texto}`);
}

async function preparar() {
  console.log("== Setup ==");
  await pedir("/api/auth/sign-up/email", { method: "POST", body: { email: EMAIL, password: PASSWORD, name: "Operador E2E" } });
  cookie = cookieDe(await pedir("/api/auth/sign-in/email", { method: "POST", body: { email: EMAIL, password: PASSWORD } }));
  ok("el dueño entra", cookie.length > 0);
  const wa = await api("/api/settings/whatsapp", { method: "PUT", body: { wabaId: WABA, phoneNumberId: PN, token: "tok-e2e" } });
  ok("conexión de WhatsApp guardada (wa-mock)", wa.res.ok, wa.texto);
  await api("/api/agent/profile", { method: "PUT", body: { enabled: false } });
  // Lo que dejó una corrida anterior, para poder repetir el guion.
  await sql`delete from team_alert`;
  await sql`delete from team_alert_settings`;
  await sql`update conversation set handoff_at = null, handoff_reason = null, ai_enabled = true`;
  await sql`delete from template where name = 'aviso_equipo'`;
  await pedir("/api/dev/wa-mock/outbox", { method: "DELETE" });
}

async function encendida() {
  console.log("\n== 1 · Configuración ==");
  const vacio = await api(RUTA);
  ok("nace apagado y sin números", vacio.json?.settings?.enabled === false && vacio.json.settings.phones.length === 0, vacio.texto);
  ok("sin sesión: 401", (await pedir(RUTA)).status === 401);
  ok("sin números no enciende (422)", (await guardar({ phones: [] })).status === 422);
  ok("un número sin código de país: 422", (await guardar({ enabled: false, phones: ["5500000000"] })).status === 422);
  ok("sin plantilla no enciende (409)", (await guardar()).json?.error?.code === "plantilla_no_lista");
  const creada = await api(`${RUTA}/template`, { method: "POST" });
  ajustes.templateId = creada.json?.template?.id ?? null;
  ok("crea la plantilla y la deja elegida", creada.status === 201 && (await api(RUTA)).json.settings.templateId === ajustes.templateId, creada.texto);
  ok("pendiente de Meta tampoco enciende (409)", (await guardar()).status === 409);
  await pedir("/api/dev/wa-mock/template-status", { method: "POST", body: { wabaId: WABA, name: "aviso_equipo", language: "es_MX", event: "APPROVED" } });
  await hasta(async () => (await sql`select 1 from template where id = ${ajustes.templateId} and status = 'approved'`)[0]);

  const viejo = await escribe("Vieja", "hola");
  await traspasa(viejo.cv);
  await sleep(1100);
  const alta = await guardar({ phones: [`+${EQUIPO[0]}`, EQUIPO[0], EQUIPO[1]] });
  ok("aprobada, enciende y quita el número repetido", alta.status === 200 && ver(alta.json.settings.phones) === ver(EQUIPO), alta.texto);
  const prueba = await api(`${RUTA}/test`, { method: "POST" });
  ok("la prueba llega a los dos", prueba.json?.results?.length === 2 && prueba.json.results.every((r) => r.ok) && (await salieron()).length === 2, prueba.texto);
  ok("y no enseña el número completo", !prueba.texto.includes(EQUIPO[0]));
  await sql`update member set role = 'member'`;
  ok("un miembro: 403 al leer, guardar y probar", (await Promise.all([api(RUTA), guardar(), api(`${RUTA}/test`, { method: "POST" })])).every((r) => r.status === 403));
  await sql`update member set role = 'owner'`;

  console.log("\n== 2 · Traspaso ==");
  await vuelta();
  ok("lo de antes de encender no avisa", (await filas(viejo.cv)).length === 0);
  const ana = await escribe("Ana", "quiero hablar con alguien");
  const contactos = (await sql`select count(*)::int as n from contact`)[0].n;
  if (process.env.BOT_API_KEY) {
    const h = await bot("/api/bot/handoff", { method: "POST", body: { conversationId: ana.cv, reason: "cliente" } });
    ok("el agente traspasa por su API", h.res.ok, h.texto);
  } else await traspasa(ana.cv);
  const antes = (await salieron()).length;
  await Promise.all([vuelta(), vuelta()]);
  await vuelta();
  const deAna = await hasta(async () => {
    const f = await filas(ana.cv);
    return f.length === 2 && f.every((x) => x.status === "enviado") ? f : null;
  });
  ok("un aviso por número, aunque corran dos vueltas a la vez", Boolean(deAna) && (await salieron()).length === antes + 2, ver(await filas(ana.cv)));
  const envio = (await salieron()).at(-1).body.template;
  const params = envio.components[0].parameters.map((p) => p.text);
  ok("plantilla, motivo, nombre y enlace", envio.name === "aviso_equipo" && params[0] === "Pidió hablar con una persona" && params[1] === `Ana ${RUN}` && params[2] === `${BASE}/inbox?conversation=${ana.cv}`, ver(params));
  ok("avisar no crea contactos", (await sql`select count(*)::int as n from contact`)[0].n === contactos);
  const mano = await escribe("Mano", "hola");
  await traspasa(mano.cv, "manual_reply");
  await vuelta();
  ok("tomarla a mano no avisa", (await filas(mano.cv)).length === 0);

  // Cincuenta y cinco traspasos ya avisados no pueden tapar al que llega después.
  const lleno = await escribe("Lleno", "hola");
  await sql`insert into contact (id, organization_id, name, wa_identity)
    select 'ct_lleno' || g || ${RUN}, organization_id, 'Relleno', 'relleno' || g || ${RUN} from conversation, generate_series(1, 55) g where id = ${lleno.cv}`;
  await sql`insert into conversation (id, organization_id, contact_id, handoff_at, handoff_reason, ai_enabled)
    select replace(id, 'ct_', 'cv_'), organization_id, id, ${new Date(Date.now() - 500)}, 'cliente', false from contact where id like ${`ct_lleno%${RUN}`}`;
  await sql`insert into team_alert (id, organization_id, conversation_id, kind, event_key, phone, params, status)
    select 'ta_' || c.id || p, c.organization_id, c.id, 'traspaso', 'traspaso:' || c.id || ':' || floor(extract(epoch from c.handoff_at) * 1000)::bigint, p, '["Relleno","x","y"]', 'omitido'
    from conversation c, unnest(${sql.array(EQUIPO)}::text[]) p where c.id like ${`cv_lleno%${RUN}`}`;
  await traspasa(lleno.cv, "cliente", 0);
  await vuelta(new Date(Date.now() + 1000));
  ok("con 55 ya avisados, el siguiente también avisa", (await filas(lleno.cv)).length === 2, ver(await filas(lleno.cv)));
  await sql`delete from contact where id like ${`ct_lleno%${RUN}`}`;

  console.log("\n== 3 · Espera ==");
  await fijar({ phones: [EQUIPO[0]], includeExcerpt: true });
  // Encendido «desde hace una hora», para que lo que se mueve al pasado cuente.
  await sql`update team_alert_settings set enabled_at = ${new Date(Date.now() - 60 * MIN)}`;
  const beto = await escribe("Beto", "¿siguen ahí?\n\nquiero una tienda");
  const hace = async (min) => {
    const t = new Date(Date.now() - min * MIN);
    await sql`update message set created_at = ${t} where conversation_id = ${beto.cv} and direction = 'in'`;
    await sql`update conversation set last_inbound_at = ${t}, ai_enabled = false where id = ${beto.cv}`;
  };
  await hace(14);
  await vuelta();
  ok("a los 14 minutos todavía no", (await filas(beto.cv)).length === 0);
  await hace(16);
  await vuelta();
  const [espera] = await filas(beto.cv);
  ok("a los 15 sí, con lo que escribió en una sola línea", espera?.kind === "espera" && espera.params[0] === "Lleva 16 minutos esperando respuesta" && espera.params[1].includes("«¿siguen ahí? quiero una tienda»"), ver(espera));
  await escribe("Beto", "¿hola?", beto.tel);
  await vuelta();
  ok("si escribe otra vez no se repite", (await filas(beto.cv)).length === 1);
  await fijar({ includeExcerpt: false });

  console.log("\n== 4 · Citas ==");
  const salud = (await pedir("/api/health")).json.features;
  if (salud.agenda && process.env.BOT_API_KEY) {
    const carla = await escribe("Carla", "quiero una cita");
    const libre = await bot(`/api/bot/availability?conversationId=${carla.cv}`);
    const huecos = libre.json?.slots ?? [];
    const cita = await bot("/api/bot/bookings", { method: "POST", body: { conversationId: carla.cv, startUtc: huecos[0]?.startUtc ?? "" } });
    await vuelta();
    const [f] = await filas(carla.cv);
    ok("la cita del agente avisa con día y hora", cita.res.ok && f?.kind === "cita_nueva" && f.status === "enviado" && /Agendó una cita para el .+\d/.test(f.params[0]), `${libre.texto.slice(0, 200)} ${cita.texto.slice(0, 200)} ${ver(f)}`);
    const otra = await bot(`/api/bot/availability?conversationId=${carla.cv}`);
    const mover = await bot("/api/bot/bookings", { method: "PATCH", body: { conversationId: carla.cv, startUtc: otra.json?.slots?.at(-1)?.startUtc ?? "" } });
    await vuelta();
    const tipos = (await filas(carla.cv)).map((x) => x.kind);
    ok("moverla también avisa", mover.res.ok && tipos.includes("cita_movida"), `${mover.texto.slice(0, 200)} ${ver(tipos)}`);
  } else console.log("  --  sin AGENDA o BOT_API_KEY: se salta");

  console.log("\n== 5 · Lo que no avisa ==");
  const lab = await escribe("Lab", "hola");
  await sql`update conversation set is_test = true where id = ${lab.cv}`;
  await traspasa(lab.cv);
  await vuelta();
  ok("el Laboratorio nunca", (await filas(lab.cv)).length === 0);
  await fijar({ onHandoff: false });
  const callada = await escribe("Callada", "hola");
  await traspasa(callada.cv);
  await vuelta();
  ok("un motivo apagado no avisa", (await filas(callada.cv)).length === 0);
  await fijar({ onHandoff: true });

  console.log("\n== 6 · Fallos ==");
  const [enviado] = (await filas(callada.cv)).length ? await filas(callada.cv) : (await vuelta(), await filas(callada.cv));
  await pedir("/api/dev/wa-mock/status", { method: "POST", body: { waMessageId: enviado.wa_message_id, status: "failed", errorCode: 131026, errorMessage: "Message undeliverable" } });
  const rechazado = await hasta(async () => (await filas(callada.cv)).find((f) => f.status === "fallido"));
  ok("un rechazo posterior de Meta se anota como fallido", Boolean(rechazado?.last_error), ver(await filas(callada.cv)));
  const diego = await escribe("Diego", "hola");
  await sql`update meta_credentials set status = 'reconnect_required'`;
  await traspasa(diego.cv);
  await vuelta();
  await sql`update meta_credentials set status = 'connected'`;
  const [sinNumero] = await filas(diego.cv);
  ok("con el número por reconectar falla y dice por qué", sinNumero?.status === "fallido" && Boolean(sinNumero.last_error), ver(sinNumero));
  const atascado = await escribe("Elsa", "hola");
  await traspasa(atascado.cv);
  await vuelta();
  await sql`update team_alert set status = 'enviando', updated_at = ${new Date(Date.now() - 11 * MIN)} where conversation_id = ${atascado.cv}`;
  const previos = (await salieron()).length;
  await vuelta();
  ok("a medio envío queda sin confirmar y no se repite", (await filas(atascado.cv))[0].status === "incierto" && (await salieron()).length === previos);
  const tope = await escribe("Tope", "hola");
  await sql`insert into team_alert (id, organization_id, conversation_id, kind, event_key, phone, params, status)
    select 'ta_tope' || g || ${RUN}, organization_id, id, 'traspaso', 'relleno' || g || ${RUN}, ${EQUIPO[0]}, '["Relleno","x","y"]', 'enviado'
    from conversation, generate_series(1, 50) g where id = ${viejo.cv}`;
  await traspasa(tope.cv);
  await vuelta();
  ok("pasado el tope diario no gasta más", (await filas(tope.cv))[0]?.last_error === "tope_diario", ver(await filas(tope.cv)));
  await sql`delete from team_alert where event_key like ${`relleno%${RUN}`}`;

  await navegador();

  await fijar({ enabled: false });
  const fin = await escribe("Final", "hola");
  await traspasa(fin.cv);
  await vuelta();
  ok("apagados, no avisa", (await filas(fin.cv)).length === 0);
}

async function abrir(opciones = {}) {
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH || undefined });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 1100 }, ...opciones });
  await ctx.addCookies(
    cookie.split("; ").map((par) => {
      const i = par.indexOf("=");
      return { name: par.slice(0, i), value: par.slice(i + 1), domain: new URL(BASE).hostname, path: "/", httpOnly: true };
    })
  );
  const page = await ctx.newPage();
  page.setDefaultTimeout(30000);
  const errores = [];
  page.on("pageerror", (e) => errores.push(e.message));
  await page.addLocatorHandler(page.locator("[data-esperando-aviso]"), (a) => a.getByRole("button", { name: /^(Cerrar|Fechar)$/ }).click());
  return { browser, page, errores };
}
async function captura(page, nombre) {
  if (!process.env.CAPTURAS) return;
  mkdirSync(process.env.CAPTURAS, { recursive: true });
  await page.screenshot({ path: path.join(process.env.CAPTURAS, `${nombre}.png`), fullPage: true });
}

async function navegador() {
  console.log("\n== 7 · En el navegador ==");
  const { browser, page, errores } = await abrir();
  try {
    await page.goto(`${BASE}/settings/alerts`, { waitUntil: "domcontentloaded", timeout: 90000 });
    const panel = page.locator("[data-avisos-equipo]");
    await panel.waitFor();
    ok("Ajustes enlaza a Avisos", (await page.locator('a[href="/settings/alerts"]').count()) > 0);
    ok("se ve la actividad con sus fallos", (await panel.getByText("Falló").count()) > 0 && (await panel.getByText("Enviado").count()) > 0);
    await captura(page, "avisos-escritorio");
    await panel.getByRole("button", { name: "Agregar número" }).click();
    await panel.getByLabel("Número 2", { exact: true }).fill("55 0000 0000");
    await panel.getByRole("button", { name: "Guardar" }).click();
    ok("un número sin código de país se explica", await panel.getByRole("alert").waitFor().then(() => true));
    await panel.getByLabel("Número 2", { exact: true }).fill(`+${EQUIPO[1]}`);
    await panel.getByRole("button", { name: "Guardar" }).click();
    await panel.getByText("Guardado.").waitFor();
    ok("corregido, se guarda", (await api(RUTA)).json.settings.phones.length === 2);
    await page.setViewportSize({ width: 390, height: 844 });
    await sleep(400);
    ok("en el teléfono no se desborda", await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    await captura(page, "avisos-telefono");
    await page.context().addCookies([{ name: "vocero-locale", value: "pt-BR", url: BASE }]);
    await page.goto(`${BASE}/settings/alerts`, { waitUntil: "domcontentloaded" });
    await panel.getByText("Quando avisar").waitFor();
    const enPt = await panel.innerText();
    ok("en portugués no queda español", !/Guardar|Números que reciben|Cuándo|Falló|Enviar prueba|Actividad/.test(enPt), enPt.slice(0, 400));
    ok("sin errores en la página", errores.length === 0, errores.join(" · "));
  } finally {
    await browser.close();
  }
}

async function apagada() {
  console.log("\n== Sin AVISOS_EQUIPO: no existe ==");
  const r = await Promise.all([api(RUTA), guardar(), api(`${RUTA}/template`, { method: "POST" }), api(`${RUTA}/test`, { method: "POST" })]);
  ok("las cuatro rutas dan 404", r.every((x) => x.status === 404), r.map((x) => x.status).join());
  const c = await escribe("Nadie", "hola");
  await sql`insert into team_alert_settings (id, organization_id, enabled, enabled_at, phones)
    select ${`tas_${RUN}`}, organization_id, true, ${new Date(Date.now() - 60 * MIN)}, ${sql.json(EQUIPO)} from conversation where id = ${c.cv}
    on conflict (organization_id) do update set enabled = true, phones = excluded.phones`;
  await traspasa(c.cv);
  const v = await vuelta();
  ok("el motor no avisa aunque la base diga encendido", v.anotados === 0 && (await filas(c.cv)).length === 0);
  const pagina = await api("/settings/branding");
  ok("Ajustes no la nombra y la pantalla es 404", !pagina.texto.includes("/settings/alerts") && (await api("/settings/alerts")).texto.includes("404"));
}

async function main() {
  try {
    await preparar();
    const salud = (await pedir("/api/health")).json?.features?.avisosEquipo;
    ok("/api/health dice si está encendida", typeof salud === "boolean", ver(salud));
    await (salud ? encendida() : apagada());
  } catch (err) {
    ok("guion", false, err instanceof Error ? err.stack : String(err));
  } finally {
    await sql.end();
  }
  console.log(`\n${checks - failures}/${checks} checks en verde`);
  process.exit(failures > 0 ? 1 : 0);
}

main();
