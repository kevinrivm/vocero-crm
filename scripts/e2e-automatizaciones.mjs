/**
 * Self-test E2E de comportamiento — 085: seguimientos automáticos.
 *
 * Conduce la app real con el wa-mock y el ai-mock (que juzga por lo que dijo
 * el cliente: «te pago el viernes» → programar ese día; «ya no me escribas» →
 * no contactar). Nadie espera horas: el guion las mueve en la base y corre
 * vueltas con `POST /api/dev/automatizaciones-tick`.
 *
 * Con `AUTOMATIZACIONES=on`:
 *   0. Configuración: nace apagada; 422 para lo que no cuadra; sin proveedor
 *      de IA no se enciende; un miembro la ve pero no la cambia.
 *   1. «te pago el viernes»: se programa UNA vez con la frase del cliente y
 *      llegada la hora sale el mensaje redactado por la IA.
 *   2-3. Si antes escribe el cliente o contesta el equipo, se cancela.
 *   4. Ventana cerrada: sin plantilla queda «atención»; con ella, sale.
 *   5. «ya no me escribas» → descartado y el contacto queda «No escribirle».
 *   6-8. Día inventado, chat de una persona, Laboratorio, lead ganado: no sale.
 *   9. Fuera de horario se aplaza; un día tarde caduca.
 *  10. Seguimiento a mano por la API: 201, 409, cancelar.
 *  11. Vista previa: cuenta, juzga y no escribe nada.
 *  12. `conTraspaso`: en un chat del equipo callado N horas sí; con el equipo
 *      reciente, pausa a mano u hostilidad, no.
 *  13. API v1 y MCP: el MCP no enciende ni programa.
 *  14. En el navegador: crear, probar, encender, programar, cancelar y «No
 *      escribirle».
 *  15. Un tropiezo de la IA no quema la conversación: se reintenta 3 veces.
 * Sin la bandera: todo en 404, el motor no hace nada y las pantallas no la
 * nombran.
 *
 * Uso (configuración estándar del self-test, ver tests/e2e/us-automatizaciones.md):
 *   node --env-file=.env scripts/e2e-automatizaciones.mjs
 *   (o `pnpm test:e2e:automatizaciones`)
 * `CAPTURAS=<carpeta>` guarda las pantallas. Sale con código 1 si algo falla.
 */
import { mkdirSync } from "node:fs";
import path from "node:path";
import { chromium } from "playwright";
import postgres from "postgres";

const BASE = process.env.APP_BASE_URL ?? "http://localhost:3000";
const PN = "PN-E2E-1";
const RUN = Date.now().toString(36).slice(-6);
const DIGITOS = String(Date.now() % 1_000_000).padStart(6, "0");
const CAPTURAS = process.env.CAPTURAS;
const EMAIL = "e2e@vocero.test";
const PASSWORD = "password-e2e-123";
const HORA = 3_600_000;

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
async function hasta(cond, ms = 15000, paso = 150) {
  const fin = Date.now() + ms;
  for (;;) {
    const v = await cond();
    if (v) return v;
    if (Date.now() > fin) return null;
    await sleep(paso);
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
const entrar = async (email, password) => cookieDe(await pedir("/api/auth/sign-in/email", { method: "POST", body: { email, password } }));

/** Una vuelta de juicios y envíos. */
async function vuelta(now = new Date()) {
  const r = await pedir("/api/dev/automatizaciones-tick", { method: "POST", body: { now: now.toISOString() } });
  if (r.status !== 200) throw new Error(`automatizaciones-tick ${r.status}: ${r.texto}`);
  return r.json;
}

// ─── Conversaciones ─────────────────────────────────────────────────────────

let nTel = 0;
let nEntrante = 0;
let nSaliente = 0;
const telefono = () => `52155${DIGITOS}${String(++nTel).padStart(2, "0")}`;

async function escribe(from, name, text) {
  const waMessageId = `wamid.auto.${RUN}.${++nEntrante}`;
  const r = await pedir("/api/dev/wa-mock/inbound", { method: "POST", body: { phoneNumberId: PN, from, name, text, waMessageId } });
  if (!r.res.ok) throw new Error(`inbound ${r.status}: ${r.texto}`);
  const m = await hasta(async () => (await sql`select conversation_id from message where wa_message_id = ${waMessageId}`)[0]);
  if (!m) throw new Error(`el entrante ${waMessageId} no llegó a la base`);
  return m.conversation_id;
}

/** Un mensaje del agente en la base, como si ya lo hubiera mandado. */
const agenteDice = (cv, texto, cuando) =>
  sql`insert into message (id, organization_id, conversation_id, direction, type, text, status, ai_generated, origin, created_at)
    select ${`msg_auto${RUN}${++nSaliente}`}, organization_id, id, 'out', 'text', ${texto}, 'delivered', true, 'ai', ${cuando}
    from conversation where id = ${cv}`;

/**
 * Una conversación «fría»: el cliente dice `ultimo` y se calla `horas`. Cuatro
 * mensajes (el mínimo para juzgar) y la última palabra del agente.
 */
async function fria(nombre, ultimo, { horas = 4 } = {}) {
  const tel = telefono();
  const name = `${nombre} ${RUN}`;
  const cv = await escribe(tel, name, "Hola, me interesa la caja de martillos");
  await escribe(tel, name, ultimo);
  const base = Date.now() - horas * HORA;
  await sql`update message set created_at = ${new Date(base - 20 * 60_000)}
    where conversation_id = ${cv} and direction = 'in' and text <> ${ultimo}`;
  await sql`update message set created_at = ${new Date(base)}
    where conversation_id = ${cv} and direction = 'in' and text = ${ultimo}`;
  await agenteDice(cv, "¡Claro! Cuesta 450 y te la enviamos.", new Date(base - 10 * 60_000));
  await agenteDice(cv, "Perfecto, aquí te espero.", new Date(base + 5 * 60_000));
  await sql`update conversation set last_inbound_at = ${new Date(base)}, last_message_at = ${new Date(base + 5 * 60_000)},
      handoff_at = null, ai_enabled = true where id = ${cv}`;
  return { cv, tel, name };
}

const filas = (cv) => sql`select id, status, status_reason, due_at, signal, sent_via, message_id, product
  from scheduled_followup where conversation_id = ${cv} order by created_at`;
const salidos = (cv) => sql`select id, text, ai_generated, type from message where conversation_id = ${cv} and direction = 'out'
  and created_at > now() at time zone 'utc' - interval '10 minutes' order by created_at`;
const vencer = (id, horas = 0) => sql`update scheduled_followup set due_at = ${new Date(Date.now() - 60_000 - horas * HORA)} where id = ${id}`;
const cerrarVentana = (cv) => sql`update conversation set last_inbound_at = now() at time zone 'utc' - interval '25 hours' where id = ${cv}`;
const programadoEn = async (cv) => {
  await vuelta();
  const f = (await filas(cv))[0];
  if (f?.status !== "programado") throw new Error(`se esperaba un seguimiento programado: ${ver(await filas(cv))}`);
  return f;
};

/** Todo el día, todos los días: el guion corre a cualquier hora. */
const SIEMPRE = { hoursStart: "00:00", hoursEnd: "23:59", days: [1, 2, 3, 4, 5, 6, 7] };
/** Lo que tarda la IA de mentira, para que pase algo mientras piensa. */
const demoraDeIa = (ms) => pedir(`/api/dev/ai-mock/v1/chat/completions?demoraMs=${ms}`);
const politica = (body) => api("/api/automations/policy", { method: "PUT", body });

const guardarIa = () =>
  api("/api/settings/ai", {
    method: "PUT",
    body: { provider: "openai_compatible", baseUrl: `${BASE}/api/dev/ai-mock`, model: "mock/agente", token: `tok-auto-${RUN}` },
  });

const AUTO = {
  trigger: "silencio",
  triggerParams: { horas: 3 },
  objective: "cerrar la venta cuando el cliente prometió pagar",
  instructions: "Solo si el cliente dijo un día concreto para pagar. Escríbele ese día, corto.",
  fallbackText: "Hola {nombre}, ¿te paso los datos para el pago?",
};

async function preparar() {
  console.log("== Setup ==");
  await pedir("/api/auth/sign-up/email", { method: "POST", body: { email: EMAIL, password: PASSWORD, name: "Operador E2E" } });
  cookie = await entrar(EMAIL, PASSWORD);
  ok("el dueño entra", cookie.length > 0);
  const wa = await api("/api/settings/whatsapp", { method: "PUT", body: { wabaId: "WABA-E2E", phoneNumberId: PN, token: "tok-e2e" } });
  ok("conexión de WhatsApp guardada (wa-mock)", wa.res.ok, wa.texto);
  // El Agente apagado: nada se despacha y se mide solo la automatización.
  const p = await api("/api/agent/profile", { method: "PUT", body: { enabled: false } });
  ok("el Agente queda apagado: los seguimientos no dependen de él", p.res.ok, p.texto);
  const [org] = await sql`select organization_id as id from meta_credentials limit 1`;
  return org.id;
}

// ─── Con la bandera ─────────────────────────────────────────────────────────

async function encendida(orgId) {
  const plantilla = `tpl_auto${RUN}`;
  console.log("\n== 0 · Configuración ==");
  ok("la política guarda horario y días", (await politica(SIEMPRE)).status === 200);
  ok("un horario al revés se rechaza (422)", (await politica({ hoursStart: "20:00", hoursEnd: "09:00" })).status === 422);
  ok("y no cambió lo guardado", (await api("/api/automations/catalog")).json?.policy?.hoursEnd === "23:59");
  const cita = await api("/api/automations", { method: "POST", body: { ...AUTO, name: `E2E cita ${RUN}`, trigger: "cita", triggerParams: {} } });
  ok("un disparador que aún no existe: 422 trigger_no_disponible", cita.status === 422 && cita.json?.error?.code === "trigger_no_disponible", cita.texto);
  await sql`insert into template (id, organization_id, name, language, category, body, status)
    values (${plantilla}, ${orgId}, ${`seguimiento_${RUN}`}, 'es_MX', 'UTILITY',
      'Hola {{1}}, te escribo por tu pedido de {{2}} que quedamos en cerrar hoy. ¿Te paso los datos para el pago?', 'approved')`;
  const mal = await api("/api/automations", { method: "POST", body: { ...AUTO, name: `E2E mal ${RUN}`, templateId: plantilla, templateVars: [{ var: "nombre" }] } });
  ok("variables que no cuadran con la plantilla: 422", mal.status === 422 && mal.json?.error?.code === "template_vars_no_cuadran", mal.texto);
  const creada = await api("/api/automations", { method: "POST", body: { ...AUTO, name: `E2E promesas ${RUN}` } });
  const auto = creada.json?.automation;
  ok("se crea, y nace apagada", creada.status === 201 && auto?.enabled === false, creada.texto);
  ok("avisa que falta la plantilla", (auto?.readiness ?? []).some((r) => r.code === "sin_plantilla" && !r.ok), ver(auto?.readiness));
  const repetida = await api("/api/automations", { method: "POST", body: { ...AUTO, name: `E2E promesas ${RUN}` } });
  ok("otra con el mismo nombre: 409", repetida.status === 409, repetida.texto);

  if (!process.env.OPENROUTER_API_TOKEN) {
    const sin = await api(`/api/automations/${auto.id}/enable`, { method: "POST" });
    ok("sin proveedor de IA no se enciende: 409 sin_llave_ia", sin.status === 409 && sin.json?.error?.code === "sin_llave_ia", sin.texto);
  }
  const ia = await guardarIa();
  ok("proveedor de IA guardado (ai-mock)", ia.res.ok, ia.texto);

  const sinZona = await api(`/api/automations/${auto.id}/enable`, { method: "POST" });
  ok("sin zona horaria confirmada no se enciende: 409 sin_zona_horaria", sinZona.status === 409 && sinZona.json?.error?.code === "sin_zona_horaria", sinZona.texto);
  ok("una zona que no existe: 422", (await politica({ timezone: "America/Atlantida" })).status === 422);
  const zona = await politica({ timezone: "America/Bogota" });
  ok("se guarda la del negocio, sin perder el horario", zona.json?.policy?.timezone === "America/Bogota" && zona.json.policy.timezoneConfirmed === true && zona.json.policy.hoursEnd === "23:59", zona.texto);

  const correo = `equipo.${RUN}@vocero.test`;
  const alta = await api("/api/settings/team", { method: "POST", body: { name: "Equipo E2E", email: correo, password: PASSWORD } });
  const miembro = await entrar(correo, PASSWORD);
  ok("un miembro del equipo entra", alta.res.ok && miembro.length > 0, alta.texto);
  ok("la ve", (await api("/api/automations", { cookie: miembro })).status === 200);
  const permisos = [];
  for (const [ruta, method, body] of [
    ["/api/automations", "POST", { ...AUTO, name: "x" }],
    [`/api/automations/${auto.id}`, "PATCH", { objective: "x" }],
    [`/api/automations/${auto.id}`, "DELETE", undefined],
    [`/api/automations/${auto.id}/enable`, "POST", {}],
    [`/api/automations/${auto.id}/pause`, "POST", {}],
    [`/api/automations/${auto.id}/preview`, "POST", {}],
    ["/api/automations/policy", "PUT", SIEMPRE],
  ]) {
    const r = await api(ruta, { method, body, cookie: miembro });
    if (r.status !== 403) permisos.push(`${method} ${ruta} → ${r.status}`);
  }
  ok("pero crear, cambiar, encender, probar o mover el horario le da 403", permisos.length === 0, permisos.join(" · "));

  const enc = await api(`/api/automations/${auto.id}/enable`, { method: "POST" });
  ok("el dueño la enciende", enc.res.ok && enc.json?.automation?.enabled === true, enc.texto);

  console.log("\n== 1 · «te pago el viernes» con la ventana abierta ==");
  const c1 = await fria("Mariana", "Va, te pago el viernes");
  const v1 = await vuelta();
  const f1 = await filas(c1.cv);
  ok("se programó una vez", f1.length === 1 && f1[0].status === "programado", `${ver(f1)} · ${ver(v1)}`);
  ok("con la frase del cliente tal cual", f1[0]?.signal === "te pago el viernes", f1[0]?.signal);
  const lista = await api(`/api/followups?conversationId=${c1.cv}&status=programado`);
  ok("para el viernes, en la hora del negocio", lista.json?.followups?.[0]?.dueAtLocal?.startsWith("vie"), lista.texto);
  await vuelta();
  ok("otra vuelta no lo programa dos veces", (await filas(c1.cv)).length === 1, ver(await filas(c1.cv)));
  ok("antes de su día no sale nada", (await salidos(c1.cv)).length === 0);
  await vencer(f1[0].id);
  // Dos vueltas a la vez, como dos procesos: solo una lo manda.
  await Promise.all([vuelta(), vuelta()]);
  const f1b = (await filas(c1.cv))[0];
  const m1 = await salidos(c1.cv);
  ok("llegada la hora sale una sola vez, redactado por la IA", f1b.status === "enviado" && f1b.sent_via === "ia" && m1.length === 1 && /^Hola, te escribo por/.test(m1[0].text), `${ver(f1b)} · ${ver(m1)}`);
  ok("es un mensaje del negocio, enlazado a su seguimiento", m1[0]?.ai_generated === false && f1b.message_id === m1[0]?.id, ver(m1));
  const outbox = (await pedir("/api/dev/wa-mock/outbox")).json?.outbox ?? [];
  ok("y a Meta le llegó", ver(outbox).includes(m1[0]?.text ?? "∅"), `${outbox.length} en el outbox`);

  console.log("\n== 2 · Si el cliente escribe antes, se cancela ==");
  const c2 = await fria("Pedro", "Ok te pago el viernes");
  await programadoEn(c2.cv);
  await escribe(c2.tel, c2.name, "Oye, ¿y si mejor pago hoy?");
  const f2 = await hasta(async () => (await filas(c2.cv)).find((f) => f.status === "cancelado"), 5000);
  ok("queda cancelado (cliente_escribio)", f2?.status_reason === "cliente_escribio", ver(await filas(c2.cv)));

  console.log("\n== 3 · Si alguien del equipo contesta, también ==");
  const c3 = await fria("Lucía", "Sí, te pago el viernes");
  await programadoEn(c3.cv);
  const resp = await api(`/api/conversations/${c3.cv}/messages`, { method: "POST", body: { text: "Te espero, cualquier cosa me dices" } });
  ok("el equipo contesta desde la Bandeja", resp.res.ok, resp.texto);
  const f3 = await hasta(async () => (await filas(c3.cv)).find((f) => f.status === "cancelado"), 5000);
  ok("queda cancelado (persona_contesto)", f3?.status_reason === "persona_contesto", ver(await filas(c3.cv)));

  console.log("\n== 3b · Lo que pasa MIENTRAS la IA piensa ==");
  const cA = await fria("Hugo", "Va, te pago el viernes");
  const fA = await programadoEn(cA.cv);
  const cB = await fria("Irma", "Va, te pago el viernes");
  const fB = await programadoEn(cB.cv);
  await demoraDeIa(4000);
  await vencer(fA.id);
  let corriendo = vuelta();
  await hasta(async () => (await filas(cA.cv))[0].status === "enviando", 5000, 50);
  await escribe(cA.tel, cA.name, "Oye, una duda");
  await corriendo;
  ok("si el cliente escribe mientras se redacta, ya no sale", (await filas(cA.cv))[0].status_reason === "cliente_escribio" && (await salidos(cA.cv)).length === 0, ver(await filas(cA.cv)));
  await vencer(fB.id);
  corriendo = vuelta();
  await hasta(async () => (await filas(cB.cv))[0].status === "enviando", 5000, 50);
  await api(`/api/automations/${auto.id}/pause`, { method: "POST", body: {} });
  await corriendo;
  ok("si la apagan mientras se redacta, tampoco", (await filas(cB.cv))[0].status_reason === "automatizacion_apagada" && (await salidos(cB.cv)).length === 0, ver(await filas(cB.cv)));
  await api(`/api/automations/${auto.id}/enable`, { method: "POST" });
  const cC = await fria("Kevin", "Va, te pago el viernes");
  corriendo = vuelta();
  await hasta(async () => (await filas(cC.cv))[0]?.status === "juzgando", 5000, 50);
  await escribe(cC.tel, cC.name, "Ya te pagué");
  await corriendo;
  ok("si escribe mientras se lee el chat, no se programa", (await filas(cC.cv))[0]?.status_reason === "cliente_escribio", ver(await filas(cC.cv)));
  await demoraDeIa(0);
  const cD = await fria("Omar", "Va, te pago el viernes");
  await programadoEn(cD.cv);
  await api(`/api/conversations/${cD.cv}`, { method: "PATCH", body: { aiEnabled: false, pauseFor: "indefinida" } });
  ok("apagar la IA a mano en el chat cancela lo programado", (await filas(cD.cv))[0].status_reason === "pausa_manual", ver(await filas(cD.cv)));

  console.log("\n== 4 · Ventana de 24 h cerrada ==");
  const c4 = await fria("Jorge", "Va, te pago el viernes");
  const f4 = await programadoEn(c4.cv);
  await cerrarVentana(c4.cv);
  await vencer(f4.id);
  await vuelta();
  const f4b = (await filas(c4.cv))[0];
  ok("sin plantilla queda «atención» y no sale nada", f4b.status === "atencion" && f4b.status_reason === "sin_ventana_ni_plantilla" && (await salidos(c4.cv)).length === 0, ver(f4b));
  const pat = await api(`/api/automations/${auto.id}`, {
    method: "PATCH",
    body: { templateId: plantilla, templateVars: [{ var: "nombre", fallback: "hola" }, { var: "producto", fallback: "tu pedido" }] },
  });
  ok("se le pone la plantilla aprobada", pat.json?.automation?.template?.status === "approved", pat.texto);
  const c4b = await fria("Raúl", "Bueno, te pago el viernes");
  const g4 = await programadoEn(c4b.cv);
  await cerrarVentana(c4b.cv);
  await vencer(g4.id);
  await vuelta();
  const g4b = (await filas(c4b.cv))[0];
  const m4 = await salidos(c4b.cv);
  ok("con plantilla sale por plantilla, con el nombre y el producto", g4b.status === "enviado" && g4b.sent_via === "plantilla" && m4.length === 1 && /Raúl/.test(m4[0].text) && /la caja de martillos/.test(m4[0].text), `${ver(g4b)} · ${ver(m4)}`);

  console.log("\n== 5 · «ya no me escribas» ==");
  const c5 = await fria("Sofía", "Ya no me escribas por favor");
  await vuelta();
  const f5 = (await filas(c5.cv))[0];
  const [ct5] = await sql`select ct.id, ct.followup_opt_out as no from contact ct join conversation c on c.contact_id = ct.id where c.id = ${c5.cv}`;
  ok("descartado, y el contacto queda «No escribirle»", f5?.status === "descartado" && f5.status_reason === "no_contactar" && ct5?.no === true, `${ver(f5)} · ${ver(ct5)}`);
  const alPedir = await api("/api/followups", { method: "POST", body: { conversationId: c5.cv, dueAt: new Date(Date.now() + 48 * HORA).toISOString(), reason: "insistir" } });
  ok("ni a mano se le puede programar: 409 opt_out", alPedir.status === 409 && alPedir.json?.error?.code === "opt_out", alPedir.texto);

  console.log("\n== 6-8 · Lo que nunca sale ==");
  const c6 = await fria("Elena", "Lo vemos [dia-inventado]");
  await vuelta();
  const f6 = (await filas(c6.cv))[0];
  ok("un día que la IA inventó se descarta", f6?.status === "descartado" && f6.status_reason === "juicio_invalido:dia", ver(f6));
  const c7 = await fria("Tomás", "Va, te pago el viernes");
  await sql`update conversation set handoff_at = now() at time zone 'utc', handoff_reason = 'cliente' where id = ${c7.cv}`;
  const lab = await fria("Laboratorio", "Va, te pago el viernes");
  await sql`update conversation set is_test = true where id = ${lab.cv}`;
  const archivo = await fria("Gerardo", "Va, te pago el viernes");
  await sql`update message set status = 'failed' where conversation_id = ${archivo.cv} and direction = 'out'`;
  const guardado = await fria("Zoe", "Va, te pago el viernes");
  await sql`update contact set archived_at = now() at time zone 'utc' where id = (select contact_id from conversation where id = ${guardado.cv})`;
  await vuelta();
  ok("un contacto archivado tampoco", (await filas(guardado.cv)).length === 0, ver(await filas(guardado.cv)));
  ok("un chat que lleva una persona ni se juzga", (await filas(c7.cv)).length === 0, ver(await filas(c7.cv)));
  ok("una conversación del Laboratorio tampoco", (await filas(lab.cv)).length === 0, ver(await filas(lab.cv)));
  ok("ni una a la que el negocio no le contestó de verdad", (await filas(archivo.cv)).length === 0, ver(await filas(archivo.cv)));
  const c8 = await fria("Ana", "Perfecto, te pago el viernes");
  await programadoEn(c8.cv);
  const [lead8] = await sql`select l.id from lead l join conversation c on c.contact_id = l.contact_id where c.id = ${c8.cv}`;
  const [ganada] = await sql`select id from pipeline_stage where organization_id = ${orgId} and kind = 'won' limit 1`;
  const mov = await api(`/api/pipeline/leads/${lead8?.id}`, { method: "PATCH", body: { stageId: ganada?.id } });
  const f8 = (await filas(c8.cv))[0];
  ok("ganar el lead cancela lo programado", mov.res.ok && f8.status === "cancelado" && f8.status_reason === "lead_cerrado", `${mov.status} · ${ver(f8)}`);

  console.log("\n== 9 · Fuera de horario y tarde ==");
  const c9 = await fria("Olga", "Va, te pago el viernes");
  const f9 = await programadoEn(c9.cv);
  await vencer(f9.id);
  // Un horario que hoy no vale en ninguna zona: ni hoy, ni ayer, ni mañana.
  const hoy = ((new Date().getUTCDay() + 6) % 7) + 1;
  const lejos = ((hoy + 2) % 7) + 1;
  await politica({ ...SIEMPRE, days: [lejos] });
  await vuelta();
  const f9b = (await filas(c9.cv))[0];
  ok("fuera de su horario no sale: se aplaza", f9b.status === "programado" && new Date(f9b.due_at).getTime() > Date.now() + 12 * HORA && (await salidos(c9.cv)).length === 0, ver(f9b));
  await politica(SIEMPRE);
  await vencer(f9.id, 25);
  await vuelta();
  const f9c = (await filas(c9.cv))[0];
  ok("un día tarde (el servidor estuvo apagado) ya no se manda", f9c.status === "cancelado" && f9c.status_reason === "caducado" && (await salidos(c9.cv)).length === 0, ver(f9c));

  console.log("\n== 10 · Seguimiento a mano por la API ==");
  const c10 = await fria("Luis", "Déjame ver y te digo");
  await vuelta();
  const pasado = new Date(Date.now() + 48 * HORA).toISOString();
  const s1 = await api("/api/followups", { method: "POST", body: { conversationId: c10.cv, dueAt: pasado, reason: "quedó de decidir" }, cookie: miembro });
  ok("un miembro lo programa", s1.status === 201 && s1.json?.followup?.status === "programado", s1.texto);
  const s2 = await api("/api/followups", { method: "POST", body: { conversationId: c10.cv, dueAt: pasado, reason: "otra vez" } });
  ok("el segundo da 409 ya_hay_uno", s2.status === 409 && s2.json?.error?.code === "ya_hay_uno", s2.texto);
  const ayer = await api("/api/followups", { method: "POST", body: { conversationId: c10.cv, dueAt: new Date(Date.now() - 24 * HORA).toISOString(), reason: "fecha mal puesta" } });
  ok("una fecha que ya pasó da 422, no sale en un minuto", ayer.status === 422 && ayer.json?.error?.code === "fecha_pasada", ayer.texto);
  const can = await api(`/api/followups/${s1.json?.followup?.id}/cancel`, { method: "POST" });
  const can2 = await api(`/api/followups/${s1.json?.followup?.id}/cancel`, { method: "POST" });
  ok("se cancela, y cancelar otra vez da 409", can.json?.followup?.status === "cancelado" && can2.status === 409, `${can.texto} · ${can2.texto}`);

  console.log("\n== 11 · Vista previa ==");
  await api(`/api/automations/${auto.id}/pause`, { method: "POST", body: {} });
  const c11 = await fria("Inés", "Listo, te pago el viernes");
  const [{ n: antes }] = await sql`select count(*)::int as n from scheduled_followup`;
  const p1 = await api(`/api/automations/${auto.id}/preview`, { method: "POST", body: { days: 2, limit: 50 } });
  ok("sin confirmar solo cuenta y estima tokens", p1.json?.candidates >= 1 && p1.json?.estimatedTokens?.input > 0 && !("judged" in p1.json), p1.texto);
  const p2 = await api(`/api/automations/${auto.id}/preview`, { method: "POST", body: { days: 2, limit: 50, confirmCost: true } });
  ok("confirmada juzga y dice qué habría programado", p2.json?.wouldSchedule >= 1 && p2.json.examples.length >= 1 && p2.json.tokens?.input > 0, p2.texto);
  const [{ n: despues }] = await sql`select count(*)::int as n from scheduled_followup`;
  ok("y no escribió filas ni mensajes", despues === antes && (await salidos(c11.cv)).length === 0, `${antes} → ${despues}`);

  await traspaso(auto.id);
  await puertas(auto.id, c10.cv);
  await navegador({ autoId: auto.id, miembro });
  await tropiezo(auto.id);
}

/** Al final: cada tropiezo deja a la IA del negocio en pausa 5 minutos. */
async function tropiezo(autoId) {
  console.log("\n== 15 · La IA tropieza ==");
  await api(`/api/automations/${autoId}/enable`, { method: "POST" });
  const c = await fria("Teo", "Va [ia-tropieza]");
  await vuelta();
  ok("un 503 no la descarta: queda para después", (await filas(c.cv)).length === 0, ver(await filas(c.cv)));
  const otra = await fria("Uma", "Va, te pago el viernes");
  await vuelta();
  ok("y mientras tanto no se le insiste al proveedor", (await filas(otra.cv)).length === 0, ver(await filas(otra.cv)));
  await vuelta(new Date(Date.now() + 6 * 60_000));
  await vuelta(new Date(Date.now() + 12 * 60_000));
  const f = (await filas(c.cv))[0];
  ok("a la tercera se descarta, y no frena a las demás", f?.status === "descartado" && f.status_reason === "error:proveedor_503", ver(await filas(c.cv)));
  await vuelta(new Date(Date.now() + 18 * 60_000));
  ok("la otra se programa en cuanto vuelve", (await filas(otra.cv))[0]?.status === "programado", ver(await filas(otra.cv)));
}

async function traspaso(autoId) {
  console.log("\n== 12 · En un chat que lleva el equipo ==");
  const conT = await api("/api/automations", {
    method: "POST",
    body: { ...AUTO, name: `E2E comprobante ${RUN}`, conTraspaso: { horasSinEquipo: 6 } },
  });
  const id = conT.json?.automation?.id;
  ok("se crea con conTraspaso", conT.status === 201 && conT.json.automation.conTraspaso?.horasSinEquipo === 6, conT.texto);
  await api(`/api/automations/${id}/enable`, { method: "POST" });
  const traspasar = async (cv, { horas = 10, equipo = horas, motivo = "manual_reply" } = {}) =>
    (await sql`update conversation set handoff_at = now() at time zone 'utc' - make_interval(hours => ${horas}),
        handoff_reason = ${motivo}, ai_enabled = false,
        last_team_out_at = now() at time zone 'utc' - make_interval(hours => ${equipo})
      where id = ${cv} returning last_team_out_at::text as equipo`)[0].equipo;

  const callado = await fria("Paty", "Va, te pago el viernes y te mando el comprobante", { horas: 7 });
  const equipoAntes = await traspasar(callado.cv);
  const reciente = await fria("Rosa", "Va, te pago el viernes", { horas: 7 });
  await traspasar(reciente.cv, { equipo: 3 });
  const enPausa = await fria("Nora", "Va, te pago el viernes", { horas: 7 });
  await traspasar(enPausa.cv);
  const pausa = await api(`/api/conversations/${enPausa.cv}`, { method: "PATCH", body: { aiEnabled: false, pauseFor: "indefinida" } });
  ok("alguien pausa la IA a mano encima del traspaso", pausa.res.ok, pausa.texto);
  const hostil = await fria("Gaby", "Va, te pago el viernes", { horas: 7 });
  await traspasar(hostil.cv, { motivo: "hostilidad" });
  await vuelta();

  const f = (await filas(callado.cv))[0];
  ok("con el equipo callado 10 h, se programa", f?.status === "programado", ver(await filas(callado.cv)));
  if (f) await vencer(f.id);
  await vuelta();
  const [c] = await sql`select handoff_at, ai_enabled, last_team_out_at::text as equipo from conversation where id = ${callado.cv}`;
  ok("sale sin quitar el traspaso ni contar como el equipo", (await filas(callado.cv))[0]?.status === "enviado" && !!c.handoff_at && c.ai_enabled === false && c.equipo === equipoAntes, `${ver(await filas(callado.cv))} · ${ver(c)} vs ${equipoAntes}`);
  const vivos = async (cv) => (await filas(cv)).filter((x) => ["programado", "enviando", "enviado"].includes(x.status)).length;
  ok("si el equipo escribió hace 3 h, no", (await vivos(reciente.cv)) === 0, ver(await filas(reciente.cv)));
  ok("con la IA en pausa a mano, no", (await vivos(enPausa.cv)) === 0, ver(await filas(enPausa.cv)));
  ok("traspasada por hostilidad, nunca", (await vivos(hostil.cv)) === 0, ver(await filas(hostil.cv)));
  const borrada = await api(`/api/automations/${id}`, { method: "DELETE" });
  ok("se borra", borrada.res.ok && (await api(`/api/automations/${id}`)).status === 404, borrada.texto);
  void autoId;
}

async function puertas(autoId, cv) {
  if (!/^(on|true|1|s[ií])$/i.test(process.env.API_V1 ?? "")) return;
  console.log("\n== 13 · API v1 y MCP ==");
  const llave = async (scopes) =>
    (await api("/api/settings/api-keys", { method: "POST", body: { name: `auto ${scopes.join("-")} ${RUN}`, scopes } })).json?.secret;
  const conf = await llave(["configure"]);
  const v1 = (cred, ruta, opts = {}) =>
    pedir(`/api/v1${ruta}`, { ...opts, headers: { authorization: `Bearer ${cred}`, accept: "application/json, text/event-stream" } });
  ok("GET /automations", (await v1(conf, "/automations")).json?.automations?.some((a) => a.id === autoId));
  const enc = await v1(conf, `/automations/${autoId}/enable`, { method: "POST" });
  ok("encender pide el permiso send, no basta configure (403)", enc.status === 403, enc.texto);
  const manda = await llave(["configure", "operate", "send"]);
  await api(`/api/automations/${autoId}/enable`, { method: "POST" });
  const cambio = await v1(manda, `/automations/${autoId}`, { method: "PATCH", body: { fallbackText: "Compra ya" } });
  ok("una encendida no se cambia por la API: 409 esta_encendida", cambio.status === 409 && cambio.json?.error?.code === "esta_encendida", cambio.texto);
  await api(`/api/automations/${autoId}/pause`, { method: "POST", body: {} });
  ok("apagada sí", (await v1(manda, `/automations/${autoId}`, { method: "PATCH", body: { maxDaysAhead: 13 } })).json?.automation?.maxDaysAhead === 13);
  const seg = await v1(manda, "/followups", { method: "POST", body: { conversationId: cv, day: new Date(Date.now() + 48 * HORA).toISOString().slice(0, 10), time: "11:00", reason: "preguntar si decidió" } });
  ok("con send, programa por día y hora del negocio", seg.status === 201 && /11:00$/.test(seg.json?.followup?.dueAtLocal ?? ""), seg.texto);
  await v1(manda, `/followups/${seg.json?.followup?.id}/cancel`, { method: "POST" });
  let id = 0;
  const rpc = async (method, params) => (await v1(manda, "/mcp", { method: "POST", body: { jsonrpc: "2.0", id: ++id, method, params } })).json;
  const tools = (await rpc("tools/list"))?.result?.tools ?? [];
  const nombres = tools.map((t) => t.name);
  ok("desde el MCP «No escribirle» solo se pone, no se quita", ver(Object.keys(tools.find((t) => t.name === "set_contact_followup_opt_out")?.inputSchema?.properties ?? {})) === '["contactId"]', ver(nombres));
  ok("el MCP trae las de configurar", ["get_automation_catalog", "create_automation", "preview_automation"].every((n) => nombres.includes(n)), ver(nombres));
  ok("y no las que le escriben a clientes, ni con send", !nombres.includes("enable_automation") && !nombres.includes("schedule_followup"), ver(nombres));
  const lista = await rpc("tools/call", { name: "list_automations", arguments: {} });
  ok("list_automations contesta", lista?.result?.isError !== true && ver(lista).includes(autoId), ver(lista).slice(0, 300));
}

// ─── Navegador ──────────────────────────────────────────────────────────────

async function abrirNavegador(galleta, opciones = {}) {
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH || undefined });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 }, timezoneId: "America/Mexico_City", ...opciones });
  await ponerSesion(ctx, galleta);
  const page = await ctx.newPage();
  page.setDefaultTimeout(30000);
  const errores = [];
  page.on("pageerror", (e) => errores.push(e.message));
  // El aviso de «te esperan» sale solo y tapa lo de abajo: se cierra, como haría una persona.
  await page.addLocatorHandler(page.locator("[data-esperando-aviso]"), (a) => a.getByRole("button", { name: "Cerrar", exact: true }).click());
  return { browser, ctx, page, errores };
}
const ponerSesion = (ctx, galleta) =>
  ctx.addCookies(
    galleta.split("; ").map((par) => {
      const i = par.indexOf("=");
      return { name: par.slice(0, i), value: par.slice(i + 1), domain: new URL(BASE).hostname, path: "/", httpOnly: true };
    })
  );
async function captura(page, nombre) {
  if (!CAPTURAS) return;
  mkdirSync(CAPTURAS, { recursive: true });
  await page.screenshot({ path: path.join(CAPTURAS, `${nombre}.png`), fullPage: false });
}

async function navegador({ autoId, miembro }) {
  console.log("\n== 14 · En el navegador ==");
  const { browser, ctx, page, errores } = await abrirNavegador(cookie);
  const avisos = [];
  page.on("dialog", (d) => {
    avisos.push(d.message());
    void d.accept();
  });
  try {
    await page.goto(`${BASE}/agent`, { waitUntil: "domcontentloaded" });
    const panel = page.locator("[data-automatizaciones]");
    await panel.waitFor();
    const nombre = `Retomar pagos ${RUN}`;
    await panel.getByRole("button", { name: "Nueva automatización" }).click();
    await panel.getByLabel("Nombre", { exact: true }).fill(nombre);
    await panel.getByLabel("Plantilla para cuando pasaron más de 24 horas").selectOption({ label: `seguimiento_${RUN}` });
    await panel.getByLabel("Qué va en {{2}}").selectOption("texto_fijo");
    await panel.getByLabel("Texto", { exact: true }).fill("martillos");
    await captura(page, "agente-formulario");
    await panel.getByRole("button", { name: "Guardar", exact: true }).click();
    const fila = panel.locator("[data-automatizacion]", { hasText: nombre });
    await fila.waitFor();
    const interruptor = fila.getByRole("switch");
    ok("se crea desde Agente y nace apagada", (await interruptor.getAttribute("aria-checked")) === "false");
    const guardada = (await api("/api/automations")).json.automations.find((a) => a.name === nombre);
    ok("con su plantilla y lo que va en cada hueco", guardada?.templateVars?.[0]?.var === "nombre" && guardada.templateVars[1]?.value === "martillos", ver(guardada?.templateVars));

    await fila.getByRole("button", { name: "Vista previa" }).click();
    await fila.getByRole("button", { name: "Probar ahora" }).click();
    await fila.getByText(/^Leyó \d+ conversaciones y habría escrito en \d+\.$/).waitFor();
    ok("la vista previa cuenta primero y lee solo al confirmarlo", (await fila.locator("[data-vista-previa] li").count()) > 0);
    await captura(page, "agente-vista-previa");

    await interruptor.click();
    await hasta(async () => (await interruptor.getAttribute("aria-checked")) === "true", 10000);
    ok("encenderla avisa que le escribe a clientes reales", avisos.some((a) => a.includes("clientes reales")) && (await interruptor.getAttribute("aria-checked")) === "true", ver(avisos));
    await interruptor.click();
    await hasta(async () => (await interruptor.getAttribute("aria-checked")) === "false", 10000);
    ok("y se apaga", (await interruptor.getAttribute("aria-checked")) === "false");

    await panel.getByRole("button", { name: "Cambiar horario" }).click();
    await panel.getByLabel("Desde", { exact: true }).fill("10:00");
    await panel.getByLabel("Zona horaria").selectOption("America/Mexico_City");
    await captura(page, "agente-horario");
    await panel.getByRole("button", { name: "Guardar horario" }).click();
    await panel.getByText(/Salen de 10:00 a 23:59 .*hora de Mexico City/).waitFor();
    ok("el horario se cambia ahí mismo", (await api("/api/automations/catalog")).json?.policy?.hoursStart === "10:00");
    await politica(SIEMPRE);

    // La Bandeja.
    const c = await fria("Beto", "Lo platico con mi socio");
    await page.goto(`${BASE}/inbox?conversation=${c.cv}`, { waitUntil: "domcontentloaded" });
    const seccion = page.locator("[data-seguimientos-contacto]");
    await seccion.waitFor();
    await seccion.getByRole("button", { name: "Programar seguimiento" }).click();
    const dia = new Date(Date.now() + 72 * HORA).toISOString().slice(0, 10);
    await seccion.getByLabel("Día").fill(dia);
    await seccion.getByLabel("Hora").fill("11:00");
    await seccion.getByLabel("Para qué").fill("preguntarle qué dijo su socio");
    await seccion.getByRole("button", { name: "Programar", exact: true }).click();
    const aviso = page.locator("[data-seguimiento]");
    await aviso.waitFor();
    const textoAviso = await aviso.innerText();
    ok("programarlo a mano se ve al momento arriba del chat", textoAviso.includes("preguntarle qué dijo su socio") && /11:00/.test(textoAviso), textoAviso);
    await captura(page, "bandeja-programado");
    await aviso.getByRole("button", { name: "Cancelar" }).click();
    await aviso.waitFor({ state: "detached" });
    ok("Cancelar lo quita", (await filas(c.cv)).at(-1)?.status_reason === "cancelado_a_mano", ver(await filas(c.cv)));
    const no = seccion.getByRole("switch", { name: "No escribirle" });
    await no.click();
    await hasta(async () => (await no.getAttribute("aria-checked")) === "true", 10000);
    ok("«No escribirle» quita el botón de programar", (await seccion.getByRole("button", { name: "Programar seguimiento" }).count()) === 0);

    // En vivo: lo que hace el motor se ve sin recargar.
    const vivo = await fria("Carla", "Va, te pago el viernes");
    await page.goto(`${BASE}/inbox?conversation=${vivo.cv}`, { waitUntil: "domcontentloaded" });
    await seccion.waitFor();
    await api(`/api/automations/${autoId}/enable`, { method: "POST" });
    await vuelta();
    await aviso.waitFor();
    ok("lo que programa la IA aparece solo, con la frase del cliente", (await aviso.innerText()).includes("te pago el viernes"));
    await escribe(vivo.tel, vivo.name, "Ya te pagué");
    await aviso.waitFor({ state: "detached" });
    ok("y desaparece solo cuando el cliente escribe", true);

    // Angosto, oscuro y en portugués.
    const p2 = await fria("Dani", "Va, te pago el viernes");
    await vuelta();
    await page.setViewportSize({ width: 375, height: 812 });
    await ctx.addCookies([{ name: "vocero-theme", value: "dark", url: BASE }]);
    await page.goto(`${BASE}/agent`, { waitUntil: "domcontentloaded" });
    await panel.waitFor();
    await panel.getByText("Próximos seguimientos").waitFor();
    const desborde = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    ok("en el teléfono no se desborda", desborde <= 0, `${desborde}px`);
    const intro = await panel.getByText(/^La IA retoma sola/).boundingBox();
    ok("y la explicación usa el ancho de la tarjeta", (intro?.width ?? 0) > 240, ver(intro));
    await panel.evaluate((el) => el.scrollIntoView());
    await captura(page, "agente-telefono-oscuro");
    void p2;
    await ctx.addCookies([{ name: "vocero-locale", value: "pt-BR", url: BASE }]);
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto(`${BASE}/agent`, { waitUntil: "domcontentloaded" });
    await panel.getByText("Próximos acompanhamentos").or(panel.getByText(/^Próximos/)).first().waitFor();
    await panel.evaluate((el) => el.scrollIntoView());
    await captura(page, "agente-portugues-oscuro");
    const enPt = await panel.innerText();
    ok("en portugués no queda texto en español", !/Vista previa|Nueva automatización|Cambiar horario|Seguimientos a mano|Borrar/.test(enPt), enPt.slice(0, 600));
    ok("sin errores en la página", errores.length === 0, errores.join(" · "));

    await ctx.clearCookies();
    await ponerSesion(ctx, miembro);
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto(`${BASE}/agent`, { waitUntil: "domcontentloaded" });
    await panel.waitFor();
    ok("un miembro la ve sin botones para cambiarla", (await panel.getByRole("button", { name: /Nueva automatización|Editar|Borrar|Vista previa|Cambiar horario/ }).count()) === 0 && (await panel.getByRole("switch").first().isDisabled()));
  } finally {
    await browser.close();
  }
}

// ─── Sin la bandera ─────────────────────────────────────────────────────────

async function apagada(orgId) {
  console.log("\n== Sin AUTOMATIZACIONES: no existe ==");
  const c = await fria("Mariana", "Va, te pago el viernes");
  const [ct] = await sql`select contact_id as id from conversation where id = ${c.cv}`;
  const abiertas = [];
  for (const [ruta, method, body] of [
    ["/api/automations", "GET"],
    ["/api/automations", "POST", { ...AUTO, name: "x" }],
    ["/api/automations/catalog", "GET"],
    ["/api/automations/policy", "PUT", SIEMPRE],
    ["/api/automations/au_x", "GET"],
    ["/api/automations/au_x/enable", "POST", {}],
    ["/api/automations/au_x/pause", "POST", {}],
    ["/api/automations/au_x/preview", "POST", {}],
    ["/api/followups", "GET"],
    ["/api/followups", "POST", { conversationId: c.cv, day: "2030-01-01", reason: "abc" }],
    ["/api/followups/sf_x/cancel", "POST"],
    [`/api/contacts/${ct.id}/followup-opt-out`, "GET"],
    [`/api/contacts/${ct.id}/followup-opt-out`, "PUT", { optOut: true }],
  ]) {
    const r = await api(ruta, { method, body });
    if (r.status !== 404) abiertas.push(`${method} ${ruta} → ${r.status}`);
  }
  ok("toda la superficie responde 404", abiertas.length === 0, abiertas.join(" · "));
  // Encendida en la base de cuando la bandera estaba puesta: igual no corre.
  await guardarIa();
  await sql`insert into automation (id, organization_id, name, trigger, trigger_params, timing, enabled, created_by)
    values (${`au_e2e${RUN}`}, ${orgId}, ${`E2E ${RUN}`}, 'silencio', '{"horas":3}', 'ia', true, 'e2e')`;
  const v = await vuelta();
  ok("el motor no lee ni escribe a nadie", v.juzgados === 0 && (await filas(c.cv)).length === 0, ver(v));
  const { browser, page, errores } = await abrirNavegador(cookie);
  try {
    const pregunta = page.waitForResponse((r) => r.url().endsWith("/api/automations"));
    await page.goto(`${BASE}/agent`, { waitUntil: "domcontentloaded" });
    await pregunta;
    await sleep(1000);
    ok("Agente no trae la tarjeta", (await page.locator("[data-automatizaciones]").count()) === 0);
    await page.goto(`${BASE}/inbox?conversation=${c.cv}`, { waitUntil: "domcontentloaded" });
    await page.getByText("Notas del contacto").first().waitFor();
    await sleep(2000);
    ok("ni la Bandeja la sección", (await page.locator("[data-seguimientos-contacto], [data-seguimiento]").count()) === 0);
    ok("sin errores en la página", errores.length === 0, errores.join(" · "));
  } finally {
    await browser.close();
  }
}

async function main() {
  try {
    const orgId = await preparar();
    const salud = (await pedir("/api/health")).json?.features?.automatizaciones;
    ok("/api/health dice si está encendida", typeof salud === "boolean", ver(salud));
    await (salud ? encendida(orgId) : apagada(orgId));
  } catch (err) {
    ok("guion", false, `Error conduciendo el guion: ${err instanceof Error ? err.stack : err}`);
  } finally {
    await sql.end();
  }
  console.log(`\n${checks - failures}/${checks} checks en verde`);
  process.exit(failures > 0 ? 1 : 0);
}

main();
