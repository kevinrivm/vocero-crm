/**
 * Self-test E2E — 080: escribir primero desde un programa
 * (`POST /api/v1/templates/send`). Guion: tests/e2e/us-plantillas-api-080.md.
 *
 * Contra la app viva con `API_V1=on` y el wa-mock:
 *
 *   1. Una llave sin `send` no manda (403); una con `send` sí.
 *   2. Con `contactId` y sin conversación previa: crea el hilo, la plantilla
 *      llega a Meta con sus variables, queda en el hilo y la IA NO se pausa.
 *   3. Con la ventana abierta y `contactId`: 409 `window_open`, sin envío.
 *   4. Con `conversationId`: manda y la IA sigue encendida.
 *   5. Regresión de la pantalla: la misma plantilla desde la Bandeja SÍ pausa
 *      la IA (068), y abrir desde la ficha sigue respondiendo igual.
 *   6. Caminos infelices: sin destino o con los dos (422), contacto ajeno o
 *      inventado (404), plantilla sin aprobar (422), falta una variable (422).
 *
 * Uso: node --env-file=<env con API_V1=on y WA_MOCK_ENABLED=true>
 *        scripts/e2e-plantillas-api-080.mjs
 */
import postgres from "postgres";

const BASE = (process.env.APP_BASE_URL ?? "http://localhost:3000").replace(/\/+$/, "");
const RUN = Date.now().toString(36);
const PN = `PN-TPLAPI-${RUN}`;
const WABA = `WABA-TPLAPI-${RUN}`;
const EMAIL = process.env.E2E_EMAIL ?? "e2e@vocero.test";
const PASSWORD = process.env.E2E_PASSWORD ?? "password-e2e-123";

const sql = postgres(process.env.DATABASE_URL, { max: 1, onnotice: () => {} });

let failures = 0;
let checks = 0;
function ok(name, cond, extra = "") {
  checks++;
  if (cond) console.log(`  ✓ ${name}`);
  else {
    failures++;
    console.log(`  ✗ ${name}${extra ? ` — ${extra}` : ""}`);
  }
}

let cookie = "";
async function ui(path, opts = {}) {
  const res = await fetch(`${BASE}${path}`, {
    ...opts,
    headers: {
      "content-type": "application/json",
      origin: BASE,
      ...(cookie ? { cookie } : {}),
      ...(opts.headers ?? {}),
    },
  });
  const set = res.headers.getSetCookie?.() ?? [];
  if (set.length) cookie = set.map((c) => c.split(";")[0]).join("; ");
  const texto = await res.text();
  let json = null;
  try {
    json = texto ? JSON.parse(texto) : null;
  } catch {}
  return { res, json, texto };
}

async function v1(cred, path, body) {
  const res = await fetch(`${BASE}/api/v1${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${cred}` },
    body: JSON.stringify(body),
  });
  const texto = await res.text();
  let json = null;
  try {
    json = texto ? JSON.parse(texto) : null;
  } catch {}
  return { res, json, texto };
}

async function outbox() {
  const { json } = await ui("/api/dev/wa-mock/outbox");
  return json?.outbox ?? [];
}

async function conversacion(id) {
  const filas = await sql`
    select ai_enabled, handoff_at, handoff_reason, last_team_out_at
    from conversation where id = ${id}`;
  return filas[0] ?? null;
}

async function nuevoContacto(cred, nombre, tel) {
  const r = await fetch(`${BASE}/api/v1/contacts`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${cred}` },
    body: JSON.stringify({ name: nombre, phone: tel }),
  });
  const j = await r.json().catch(() => null);
  return (j?.contact ?? j)?.id;
}

async function plantilla(nombre, cuerpo, aprobar) {
  const c = await ui("/api/templates", {
    method: "POST",
    body: JSON.stringify({ name: nombre, language: "es_MX", category: "UTILITY", body: cuerpo }),
  });
  if (aprobar) {
    await ui("/api/dev/wa-mock/template-status", {
      method: "POST",
      body: JSON.stringify({ wabaId: WABA, name: nombre, language: "es_MX", event: "APPROVED", notify: false }),
    });
  }
  await ui("/api/templates/sync", { method: "POST" });
  const { json } = await ui("/api/templates");
  return { alta: c.res.status, tpl: (json?.templates ?? []).find((t) => t.name === nombre) };
}

async function main() {
  if (!process.env.DATABASE_URL) {
    console.error("Falta DATABASE_URL.");
    process.exit(2);
  }

  console.log("== Preparación ==");
  let r = await ui("/api/auth/sign-up/email", { method: "POST", body: JSON.stringify({ email: EMAIL, password: PASSWORD, name: "Dueña E2E" }) });
  if (!r.res.ok) r = await ui("/api/auth/sign-in/email", { method: "POST", body: JSON.stringify({ email: EMAIL, password: PASSWORD }) });
  ok("login de la dueña", r.res.ok, r.texto);
  r = await ui("/api/settings/whatsapp", { method: "PUT", body: JSON.stringify({ wabaId: WABA, phoneNumberId: PN, token: "tok-tplapi" }) });
  ok("WhatsApp conectado", r.res.ok, r.texto);

  const crear = async (name, scopes) =>
    (await ui("/api/settings/api-keys", { method: "POST", body: JSON.stringify({ name, scopes }) })).json?.secret;
  const soloOpera = await crear(`opera ${RUN}`, ["operate"]);
  const n8n = await crear(`n8n ${RUN}`, ["operate", "send"]);
  ok("llaves creadas", /^vk_/.test(soloOpera ?? "") && /^vk_/.test(n8n ?? ""));

  const { tpl } = await plantilla(`aviso_saldo_${RUN}`, "Hola {{1}}, tu saldo de {{2}} vence el {{3}}.", true);
  ok("plantilla de 3 variables aprobada", tpl?.status === "approved", JSON.stringify(tpl));
  const { tpl: pendiente } = await plantilla(`pendiente_${RUN}`, "Hola {{1}}, seguimos aquí.", false);
  ok("otra plantilla sin aprobar", pendiente && pendiente.status !== "approved", JSON.stringify(pendiente));

  const sufijo = String(Date.now() % 1e7).padStart(7, "0");
  const telA = `521550${sufijo}`;
  const contactoA = await nuevoContacto(n8n, `Cliente Cobro ${RUN}`, telA);
  ok("contacto creado por la v1", Boolean(contactoA), String(contactoA));

  const vars = ["Ana", "Google Ads", "01-12-26"];

  console.log("\n== 1 · El permiso ==");
  r = await v1(soloOpera, "/templates/send", { contactId: contactoA, templateId: tpl?.id, variables: vars });
  ok("una llave sin `send`: 403 insufficient_scope", r.res.status === 403 && r.json?.error?.code === "insufficient_scope", r.texto);

  console.log("\n== 2 · Escribir primero con contactId ==");
  const antes = (await outbox()).length;
  r = await v1(n8n, "/templates/send", { contactId: contactoA, templateId: tpl?.id, variables: vars });
  ok("200 con messageId y conversationId", r.res.ok && r.json?.messageId && /^cv_/.test(r.json?.conversationId ?? ""), r.texto);
  const convA = r.json?.conversationId;
  const salida = await outbox();
  const ultimo = salida[salida.length - 1]?.body;
  const params = ultimo?.template?.components?.find((c) => c.type === "body")?.parameters ?? [];
  ok("salió UN mensaje a Meta", salida.length === antes + 1, `${antes} → ${salida.length}`);
  ok("es type=template, al contacto", ultimo?.type === "template" && String(ultimo?.to ?? "").endsWith(sufijo), JSON.stringify(ultimo)?.slice(0, 200));
  ok("las 3 variables en orden", params.map((p) => p.text).join("|") === vars.join("|"), JSON.stringify(params));
  const hilo = await ui(`/api/conversations/${convA}/messages`);
  const enHilo = (hilo.json?.messages ?? []).find((m) => m.type === "template");
  ok("queda en el hilo, ya sustituida", enHilo?.text?.includes("Hola Ana") && enHilo?.text?.includes("01-12-26"), enHilo?.text);
  let c = await conversacion(convA);
  ok("la IA NO se pausa (la mandó un programa)", c?.ai_enabled === true && c?.handoff_at === null, JSON.stringify(c));
  ok("no cuenta como salida del equipo", c?.last_team_out_at === null, JSON.stringify(c));

  console.log("\n== 3 · Ventana abierta con contactId ==");
  r = await ui("/api/dev/wa-mock/inbound", { method: "POST", body: JSON.stringify({ phoneNumberId: PN, from: telA, name: "Cliente Cobro", text: "Ya hice la recarga" }) });
  ok("el cliente contesta", r.res.ok, r.texto);
  // El webhook se procesa en after(): espera a que la ventana se abra.
  let abierta = false;
  for (let i = 0; i < 40 && !abierta; i++) {
    const f = await sql`select last_inbound_at from conversation where id = ${convA}`;
    abierta = Boolean(f[0]?.last_inbound_at);
    if (!abierta) await new Promise((s) => setTimeout(s, 250));
  }
  ok("la ventana quedó abierta", abierta);
  const antes3 = (await outbox()).length;
  r = await v1(n8n, "/templates/send", { contactId: contactoA, templateId: tpl?.id, variables: vars });
  ok("409 window_open", r.res.status === 409 && r.json?.error?.code === "window_open", r.texto);
  ok("y no gastó la plantilla", (await outbox()).length === antes3);

  console.log("\n== 4 · Con conversationId ==");
  r = await v1(n8n, "/templates/send", { conversationId: convA, templateId: tpl?.id, variables: vars });
  ok("200 aunque la ventana esté abierta (manda quien llama)", r.res.ok && r.json?.conversationId === convA, r.texto);
  c = await conversacion(convA);
  ok("la IA sigue encendida", c?.ai_enabled === true && c?.handoff_at === null, JSON.stringify(c));

  console.log("\n== 5 · La pantalla no cambió ==");
  r = await ui(`/api/conversations/${convA}/messages/template`, { method: "POST", body: JSON.stringify({ templateId: tpl?.id, variables: vars }) });
  ok("la Bandeja manda la plantilla (200)", r.res.ok && r.json?.messageId, r.texto);
  c = await conversacion(convA);
  ok("…y ESA sí pausa la IA (068)", c?.ai_enabled === false && c?.handoff_reason === "manual_reply", JSON.stringify(c));
  const telB = `521551${sufijo}`;
  const contactoB = await nuevoContacto(n8n, `Cliente Ficha ${RUN}`, telB);
  r = await ui(`/api/contacts/${contactoB}/start-conversation`, { method: "POST", body: JSON.stringify({ templateId: tpl?.id, variables: vars }) });
  ok("abrir desde la ficha sigue igual (200, mismas llaves)", r.res.ok && r.json?.messageId && /^cv_/.test(r.json?.conversationId ?? ""), r.texto);
  c = await conversacion(r.json?.conversationId);
  ok("…y cuenta como salida del equipo (076)", c?.last_team_out_at !== null, JSON.stringify(c));
  r = await ui(`/api/contacts/${contactoA}/start-conversation`, { method: "POST", body: JSON.stringify({ templateId: tpl?.id, variables: vars }) });
  ok("la ficha también rechaza con la ventana abierta (409)", r.res.status === 409 && r.json?.error?.code === "window_open", r.texto);
  r = await ui(`/api/contacts/ct_inventado_${RUN}/start-conversation`, { method: "POST", body: JSON.stringify({ templateId: tpl?.id, variables: vars }) });
  ok("la ficha con un contacto inventado: 404", r.res.status === 404, r.texto);

  console.log("\n== 6 · Caminos infelices ==");
  r = await v1(n8n, "/templates/send", { templateId: tpl?.id, variables: vars });
  ok("sin destino: 422", r.res.status === 422, r.texto);
  r = await v1(n8n, "/templates/send", { contactId: contactoA, conversationId: convA, templateId: tpl?.id, variables: vars });
  ok("con los dos destinos: 422", r.res.status === 422, r.texto);
  r = await v1(n8n, "/templates/send", { contactId: `ct_inventado_${RUN}`, templateId: tpl?.id, variables: vars });
  ok("contacto inventado: 404", r.res.status === 404, r.texto);
  r = await v1(n8n, "/templates/send", { conversationId: `cv_inventada_${RUN}`, templateId: tpl?.id, variables: vars });
  ok("conversación inventada: 404, no 500", r.res.status === 404, r.texto);
  const telC = `521552${sufijo}`;
  const contactoC = await nuevoContacto(n8n, `Cliente C ${RUN}`, telC);
  r = await v1(n8n, "/templates/send", { contactId: contactoC, templateId: pendiente?.id, variables: ["Ana"] });
  ok("plantilla sin aprobar: 422", r.res.status === 422, r.texto);
  r = await v1(n8n, "/templates/send", { contactId: contactoC, templateId: tpl?.id, variables: ["Ana", "Ads"] });
  ok("falta una variable: 422 y dice cuál", r.res.status === 422 && /\{\{3\}\}/.test(r.json?.error?.message ?? ""), r.texto);
  r = await v1(n8n, "/templates/send", { contactId: contactoC, templateId: `tpl_inventada_${RUN}`, variables: vars });
  ok("plantilla inventada: 404", r.res.status === 404, r.texto);

  await sql.end();
  console.log(`\n${checks - failures}/${checks} checks en verde`);
  process.exit(failures > 0 ? 1 : 0);
}

main().catch(async (err) => {
  console.error(err);
  await sql.end().catch(() => {});
  process.exit(1);
});
