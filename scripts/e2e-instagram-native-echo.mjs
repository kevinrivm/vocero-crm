/** E2E del webhook de Instagram por HTTP, con PostgreSQL local y Graph simulado. */
import assert from "node:assert/strict";
import { createHash, createHmac, randomInt, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { setTimeout as esperar } from "node:timers/promises";
import postgres from "postgres";

const app = new URL(process.env.APP_BASE_URL ?? "http://127.0.0.1:3471");
const graph = new URL(process.env.IG_GRAPH_BASE_URL ?? "http://127.0.0.1:4571");
const brain = new URL(process.env.BRAIN_DISPATCH_URL ?? "");
const db = new URL(process.env.DATABASE_URL ?? "");
const { META_APP_SECRET: secreto, META_WEBHOOK_VERIFY_TOKEN: tokenWebhook, BOT_API_KEY: llaveBot } = process.env;
for (const destino of [app, graph, brain, db]) assert(["127.0.0.1", "localhost"].includes(destino.hostname));
assert.equal(brain.origin, graph.origin);
assert(db.pathname.endsWith("_test"), "Usa una base local desechable con sufijo _test");
assert(secreto && tokenWebhook && llaveBot, "Faltan credenciales sintéticas de la prueba");

const sql = postgres(db.toString(), { max: 4, onnotice() {}, connection: { TimeZone: "UTC" } });
const cuenta = "17841400000000001";
const cliente = `570${Date.now()}${String(randomInt(0, 1_000_000)).padStart(6, "0")}`;
const midPropio = `mid.${randomUUID()}`;
const mediaVacia = { is_unsupported: true };
let cookie = "";
let envios = 0;
let errorGraph;
const despachos = [];
const llamadasGraph = [];

async function api(path, { body, headers = {}, method = "GET" } = {}) {
  const respuesta = await fetch(new URL(path, app), {
    method,
    headers: { "content-type": "application/json", origin: app.origin, ...(cookie && { cookie }), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  });
  if (respuesta.headers.getSetCookie().length) {
    cookie = respuesta.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  }
  return { status: respuesta.status, json: await respuesta.json().catch(() => null) };
}

async function hasta(fn, motivo) {
  const fin = Date.now() + 8_000;
  while (Date.now() < fin) {
    const resultado = await fn();
    if (resultado) return resultado;
    await esperar(35);
  }
  assert.fail(motivo);
}

async function webhook({ mid, texto, at = Date.now(), eco = false, emisor, firmaValida = true, extra = {} }) {
  const payload = { object: "instagram", entry: [{ id: cuenta, time: at, messaging: [{
    sender: { id: emisor ?? (eco ? cuenta : cliente) }, recipient: { id: eco ? cliente : cuenta }, timestamp: at,
    message: { mid, text: texto, ...(eco ? { is_echo: true } : {}), ...extra },
  }] }] };
  const cuerpo = JSON.stringify(payload);
  const firma = createHmac("sha256", firmaValida ? secreto : `${secreto}-incorrecto`).update(cuerpo).digest("hex");
  const { status } = await api(`/api/webhooks/ig/${tokenWebhook}`, {
    method: "POST", body: payload, headers: { "x-hub-signature-256": `sha256=${firma}` },
  });
  const huella = createHash("sha256").update(cuerpo).digest("hex");
  return { status, huella };
}

async function estadoEvento(huella) {
  const [evento] = await sql`select status from webhook_event where huella = ${huella}`;
  return evento?.status;
}

async function entregar(entrada) {
  const { status, huella } = await webhook(entrada);
  assert.equal(status, 200);
  await hasta(async () => (await estadoEvento(huella)) === "procesado", `Webhook ${entrada.mid} no terminó`);
}

async function conversacion() {
  const [fila] = await sql`select c.*, p.name as contact_name,
      c.last_team_out_at at time zone 'UTC' as last_team_out_utc,
      c.last_inbound_at at time zone 'UTC' as last_inbound_utc
    from conversation c join contact p on p.id = c.contact_id where p.wa_identity = ${`ig:${cliente}`}`;
  return fila;
}

const bot = (conversationId) => api("/api/bot/messages", {
  method: "POST", body: { conversationId, text: "Mensaje del cerebro de prueba" }, headers: { "x-api-key": llaveBot },
});

const servidor = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, graph);
    llamadasGraph.push({ method: req.method, path: url.pathname, fields: url.searchParams.get("fields") });
    res.setHeader("content-type", "application/json");
    if (req.method === "GET" && url.pathname.endsWith("/me")) {
      assert(["id,username", "user_id,username"].includes(url.searchParams.get("fields")));
      res.end(JSON.stringify({ id: cuenta, user_id: cuenta, username: "equipo_sintetico" }));
      return;
    }
    if (req.method === "GET" && url.pathname.endsWith(`/${cliente}`)) {
      assert.equal(url.searchParams.get("fields"), "name,username");
      assert.equal(req.headers.authorization, "Bearer token-local-de-prueba");
      res.end(JSON.stringify({ name: "Visitante sintético", username: "visitante_sintetico" }));
      return;
    }
    if (req.method === "POST" && url.pathname === brain.pathname) {
      const trozos = [];
      for await (const trozo of req) trozos.push(trozo);
      despachos.push(JSON.parse(Buffer.concat(trozos).toString("utf8")));
      res.statusCode = 204;
      res.end();
      return;
    }
    if (req.method === "POST" && url.pathname.endsWith(`/${cuenta}/messages`)) {
      envios += 1;
      const { status, huella } = await webhook({ mid: midPropio, texto: "Mensaje del cerebro de prueba", eco: true });
      assert.equal(status, 200, "La ruta acusa el eco antes del ID de Graph");
      await hasta(async () => (await estadoEvento(huella)) === "en_proceso", "El eco no entró al worker");
      const [ecoPrematuro] = await sql`select id from message where wa_message_id = ${`ig_${midPropio}`}`;
      assert.equal(ecoPrematuro, undefined, "El eco espera el guardado del ID original");
      res.end(JSON.stringify({ message_id: midPropio }));
      return;
    }
    res.statusCode = 404;
    res.end();
  } catch (err) {
    errorGraph = err;
    res.statusCode = 500;
    res.end();
  }
});

await new Promise((resolve, reject) => servidor.once("error", reject).listen(Number(graph.port), graph.hostname, resolve));
try {
  const datos = { email: "duena-eco@vocero.test", password: "prueba-local-eco-3467", name: "Dueña de prueba" };
  let login = await api("/api/auth/sign-up/email", { method: "POST", body: datos });
  if (login.status !== 200) login = await api("/api/auth/sign-in/email", { method: "POST", body: datos });
  assert.equal(login.status, 200, JSON.stringify(login.json));

  const configurada = await api("/api/settings/instagram", {
    method: "PUT", body: { source: "meta", igUserId: cuenta, token: "token-local-de-prueba" },
  });
  if (errorGraph) throw errorGraph;
  assert.equal(configurada.status, 200, JSON.stringify(configurada.json));

  await entregar({ mid: `entrada-${cliente}`, texto: "Consulta de prueba" });
  const original = await conversacion();
  assert.equal(original.channel, "instagram");
  assert(llamadasGraph.some((llamada) => llamada.method === "GET" && llamada.path.endsWith(`/${cliente}`)),
    `No se consultó el perfil de ${cliente}; llamadas Graph: ${JSON.stringify(llamadasGraph)}`);
  assert.equal(original.contact_name, "Visitante sintético");
  assert.equal(original.ai_enabled, true);
  const enviado = await bot(original.id);
  if (errorGraph) throw errorGraph;
  assert.equal(enviado.status, 200, JSON.stringify(enviado.json));
  await entregar({ mid: midPropio, texto: "Mensaje del cerebro de prueba", eco: true });
  const propios = await sql`select origin, ai_generated from message where wa_message_id in (${midPropio}, ${`ig_${midPropio}`})`;
  assert.deepEqual([...propios], [{ origin: "ai", ai_generated: true }]);
  assert.equal((await conversacion()).ai_enabled, true);
  console.log("OK · Eco propio antes y después de Graph deja un mensaje de IA y ninguna pausa");

  let pendiente;
  await sql.begin(async (tx) => {
    await tx`select id from conversation where id = ${original.id} for update`;
    pendiente = bot(original.id);
    await hasta(async () => {
      const [fila] = await sql`select pid from pg_stat_activity where datname = current_database()
        and wait_event_type = 'Lock' and query like '%"conversation"%for update%' limit 1`;
      return fila;
    }, "El envío no esperó el bloqueo de la conversación");
    await tx`update conversation set ai_enabled = false where id = ${original.id}`;
  });
  assert.equal((await pendiente).json?.error?.code, "ai_paused");
  assert.equal(envios, 1, "La pausa bajo bloqueo evita que se llame a Graph");
  await sql`update conversation set ai_enabled = true where id = ${original.id}`;
  console.log("OK · La validación bajo bloqueo gana a un envío que leyó el estado anterior");

  const midManual = `manual-${cliente}`;
  const invalido = await webhook({ mid: midManual, texto: "Equipo", eco: true, firmaValida: false });
  assert.equal(invalido.status, 401);
  await entregar({ mid: midManual, texto: "Equipo", eco: true, emisor: "otra-cuenta" });
  assert.equal((await conversacion()).ai_enabled, true);

  // Envejecer la salida previa de IA para que el último turno humano pueda
  // cumplir las 24 h y siga siendo posterior a la IA en la nota de atención.
  const at = Date.now() - 25 * 3600_000;
  await sql`update message set created_at = ${new Date(at - 2000).toISOString()}::timestamp
    where wa_message_id in (${midPropio}, ${`ig_entrada-${cliente}`})`;
  await entregar({ mid: midManual, texto: "Equipo", eco: true, at });
  const pausada = await conversacion();
  assert.equal(pausada.ai_enabled, false);
  assert.equal(pausada.handoff_reason, "manual_reply");
  assert.equal(+pausada.last_team_out_utc, at);
  assert.equal(+pausada.last_inbound_utc, +original.last_inbound_utc);
  assert.equal(pausada.unread_count, original.unread_count);
  const bloqueado = await bot(original.id);
  assert.equal(bloqueado.json?.error?.code, "ai_paused");
  assert.equal(envios, 1);
  await entregar({ mid: midManual, texto: "Entrega repetida", eco: true });
  const ecos = await sql`select direction, origin, status, text from message where wa_message_id = ${`ig_${midManual}`}`;
  assert.deepEqual([...ecos], [{ direction: "out", origin: "manual", status: "sent", text: "Equipo" }]);
  const historial = await api(`/api/conversations/${original.id}/messages`);
  assert.equal(historial.status, 200);
  const delEquipo = historial.json.messages.filter((mensaje) => mensaje.text === "Equipo");
  assert.equal(delEquipo.length, 1);
  assert.equal(delEquipo[0].direction, "out");
  assert.equal(delEquipo[0].createdAt, new Date(at).toISOString());
  assert.equal(+(await conversacion()).last_team_out_utc, at);
  console.log("OK · Eco nativo firmado, deduplicado, sin abrir ventana y con pausa efectiva");

  await sql`update agent_profile set enabled = true, reactivate_after_hours = 24 where organization_id = ${original.organization_id}`;
  await entregar({ mid: `reactivar-${cliente}`, texto: "El cliente volvió" });
  assert.equal((await conversacion()).ai_enabled, true);
  const midTardio = `tardio-${cliente}`;
  await entregar({ mid: midTardio, eco: true, at: at - 3000, extra: mediaVacia });
  assert.equal((await conversacion()).ai_enabled, true);
  const [tardio] = await sql`select type from message where wa_message_id = ${`ig_${midTardio}`}`;
  assert.equal(tardio?.type, "unsupported");
  const vuelta = await hasta(() => despachos.find((d) => d.conversation.id === original.id),
    "El DM nuevo quedó sin despacho después del eco tardío");
  assert.deepEqual(vuelta.messages.map((m) => m.text), ["El cliente volvió"]);
  assert.equal(vuelta.conversation.windowOpen, true);
  assert.equal(vuelta.humanAttention?.lastTeamMessageAt, new Date(at).toISOString());
  assert.deepEqual(vuelta.humanAttention?.messages.filter((m) => m.author === "team").map((m) => m.text), ["Equipo"]);
  console.log("OK · Reactivación y despacho de un DM nuevo con su nota de atención humana en orden");
  await sql`update conversation set ai_enabled = false, ai_paused_until = null, handoff_at = null, handoff_reason = null where id = ${original.id}`;
  await entregar({ mid: `protegido-${cliente}`, texto: "Equipo en pausa protegida", eco: true });
  const protegida = await conversacion();
  assert.equal(protegida.ai_enabled, false);
  assert.equal(protegida.handoff_at, null);
  await sql`update conversation set handoff_reason = 'hostilidad', handoff_at = now() where id = ${original.id}`;
  await entregar({ mid: `traspaso-${cliente}`, texto: "Equipo en traspaso", eco: true });
  assert.equal((await conversacion()).handoff_reason, "hostilidad");
  await sql`update conversation
    set ai_enabled = true, handoff_reason = null, handoff_at = null, last_inbound_at = now() - interval '25 hours'
    where id = ${original.id}`;
  const cerrada = await bot(original.id);
  assert.equal(cerrada.json?.error?.code, "window_closed");
  assert.equal(envios, 1);
  console.log("OK · Pausa protegida y ventana de IA de 24 h; los ecos no la extienden");
} finally {
  await sql.end();
  await new Promise((resolve) => servidor.close(resolve));
}
