/**
 * Self-test E2E de comportamiento — #196: mensajes borrados en WhatsApp.
 *
 * Conduce la app real con el wa-mock y el cerebro falso compartido
 * (`scripts/lib/cerebro-falso.mjs`), como Nea:
 *
 *   - El cliente borra uno de sus dos mensajes (`type: "revoke"`): solo ese
 *     queda con `deletedAt`; el otro sigue igual. El borrado no crea un
 *     mensaje vacío, no suma no leídos ni despierta al cerebro.
 *   - Repetir el borrado no cambia nada; borrar un wamid que el CRM no tiene
 *     contesta 200 y no truena; alguien que no es el autor no puede borrar.
 *   - El negocio borra desde el teléfono un mensaje suyo (eco): queda marcado.
 *     Un eco no puede borrar un mensaje del cliente.
 *   - La lista dice «Mensaje eliminado» y la búsqueda ya no lo encuentra.
 *   - En la bandeja: la burbuja dice «Este mensaje fue eliminado», el equipo
 *     puede abrir lo que decía, y un borrado nuevo se pinta en vivo (SSE).
 *
 * Uso (configuración estándar de la 036, ver `scripts/lib/cerebro-falso.mjs`):
 *   node --env-file=.env scripts/e2e-mensaje-eliminado.mjs
 *   (o `pnpm test:e2e:mensaje-eliminado`)
 *
 * Sale con código 1 si algún check falla. Guion: tests/e2e/us-mensaje-eliminado.md.
 */
import { mkdirSync } from "node:fs";
import path from "node:path";
import { chromium } from "playwright";
import { apagarAgente, encenderAgente, levantarCerebroFalso } from "./lib/cerebro-falso.mjs";

const BASE = process.env.APP_BASE_URL ?? "http://localhost:3000";
const BOT_KEY = process.env.BOT_API_KEY ?? "";
const COALESCE = Number(process.env.AGENT_COALESCE_MS ?? 6000);
const CAPTURAS = process.env.CAPTURAS_DIR || "";
const EMAIL = process.env.E2E_EMAIL ?? "e2e@vocero.test";
const PASSWORD = process.env.E2E_PASSWORD ?? "password-e2e-123";

const RUN = Date.now().toString(36);
const MARCA = `#${RUN}`;
const PN = `PN-196-${RUN}`;
const DIGITOS = String(Date.now() % 100_000_000).padStart(8, "0");
const TEL = `52144${DIGITOS}`;
const OTRO_TEL = `52133${DIGITOS}`;

let failures = 0;
let checks = 0;
function ok(name, cond, extra = "") {
  checks++;
  if (cond) console.log(`  OK  ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}${extra ? ` — ${extra}` : ""}`);
  }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** Espera a que algo OCURRA, en vez de dormir un rato y confiar. */
async function hasta(cond, ms = 20000, paso = 250) {
  const fin = Date.now() + ms;
  for (;;) {
    try {
      const v = await cond();
      if (v) return v;
    } catch {
      // reintenta
    }
    if (Date.now() > fin) return null;
    await sleep(paso);
  }
}

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const req = ctx.request;

async function api(ruta, { method = "GET", body } = {}) {
  const res = await req.fetch(`${BASE}${ruta}`, {
    method,
    headers: { origin: BASE, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    ...(body !== undefined ? { data: JSON.stringify(body) } : {}),
  });
  let json = null;
  try {
    json = await res.json();
  } catch {}
  return { status: res.status(), ok: res.ok(), json };
}

/** Adaptador para `encenderAgente`/`apagarAgente`, que esperan `{ res, json }`. */
const apiFetchLike = async (ruta, opts = {}) => {
  const r = await api(ruta, {
    method: opts.method ?? "GET",
    body: opts.body !== undefined ? JSON.parse(opts.body) : undefined,
  });
  return { res: { ok: r.ok, status: r.status }, json: r.json };
};

const mensajesDe = async (convId) =>
  (await api(`/api/conversations/${convId}/messages`)).json?.messages ?? [];
const conversaciones = async () => (await api("/api/conversations")).json?.conversations ?? [];
const porNombre = (nombre) =>
  hasta(async () => (await conversaciones()).find((c) => c.contact.name === nombre && c.lastInboundAt), 30000);

let nWa = 0;
const ts = () => Math.floor(Date.now() / 1000) + ++nWa;
const entrante = (body) =>
  api("/api/dev/wa-mock/inbound", { method: "POST", body: { phoneNumberId: PN, timestamp: ts(), ...body } });
const eco = (body) =>
  api("/api/dev/wa-mock/echo", { method: "POST", body: { phoneNumberId: PN, timestamp: ts(), ...body } });
const borrado = (original) => ({ type: "revoke", extra: { revoke: { original_message_id: original } } });

let cerebro;
const despachosDe = (convId) =>
  cerebro.estado.recibidos.filter(
    (r) => r.evento?.conversation?.id === convId && Array.isArray(r.evento?.messages)
  );

async function captura(page, nombre) {
  if (!CAPTURAS) return;
  mkdirSync(CAPTURAS, { recursive: true });
  await page.screenshot({ path: path.join(CAPTURAS, nombre) });
  console.log(`    (captura: ${nombre})`);
}

// ---------------------------------------------------------------------------

async function preparar() {
  console.log("== Setup ==");
  let r = await api("/api/auth/sign-up/email", {
    method: "POST",
    body: { email: EMAIL, password: PASSWORD, name: "Operador E2E" },
  });
  if (!r.ok) {
    r = await api("/api/auth/sign-in/email", { method: "POST", body: { email: EMAIL, password: PASSWORD } });
  }
  ok("registro o login del operador", r.ok, JSON.stringify(r.json));
  r = await api("/api/settings/whatsapp", {
    method: "PUT",
    body: { wabaId: `WABA-196-${RUN}`, phoneNumberId: PN, token: "tok-196" },
  });
  ok("WhatsApp conectado (wa-mock)", r.ok, JSON.stringify(r.json));
  const perfil = await encenderAgente(apiFetchLike);
  ok("agente encendido (contesta el cerebro falso)", perfil.res.ok, JSON.stringify(perfil.json));
}

async function cliente() {
  console.log("\n== El cliente borra un mensaje suyo ==");
  const nombre = `Bruno Borra ${MARCA}`;
  const wamidQueda = `wamid.queda.${RUN}`;
  const wamidSeVa = `wamid.seva.${RUN}`;
  const textoSeVa = `mi tarjeta es 4111 1111 ${MARCA}`;
  await entrante({ from: TEL, name: nombre, type: "text", text: `hola, quiero info ${MARCA}`, waMessageId: wamidQueda });
  await entrante({ from: TEL, name: nombre, type: "text", text: textoSeVa, waMessageId: wamidSeVa });
  const conv = await porNombre(nombre);
  ok("la conversación aparece", Boolean(conv));
  if (!conv) return null;
  await hasta(async () => (await mensajesDe(conv.id)).filter((m) => m.direction === "in").length >= 2);
  // Que el agente conteste lo suyo antes de borrar: así el borrado se mide solo.
  await hasta(async () => despachosDe(conv.id).length >= 1, COALESCE + 30000);
  await hasta(async () => (await mensajesDe(conv.id)).some((m) => m.direction === "out"), 30000);
  await sleep(COALESCE + 1500);
  const despachosAntes = despachosDe(conv.id).length;
  const noLeidosAntes = (await conversaciones()).find((c) => c.id === conv.id)?.unreadCount;
  const totalAntes = (await mensajesDe(conv.id)).length;

  const r = await entrante({ from: TEL, name: nombre, waMessageId: `wamid.revoke1.${RUN}`, ...borrado(wamidSeVa) });
  ok("el webhook acepta el borrado", r.ok, JSON.stringify(r.json));
  const marcado = await hasta(async () =>
    (await mensajesDe(conv.id)).find((m) => m.text === textoSeVa && m.deletedAt)
  );
  ok("el mensaje borrado queda con su hora de borrado", Boolean(marcado), JSON.stringify(marcado));
  const queda = (await mensajesDe(conv.id)).find((m) => m.text?.startsWith("hola, quiero info"));
  ok("el otro mensaje sigue igual", queda && queda.deletedAt === null, JSON.stringify(queda));
  ok("el borrado no crea un mensaje vacío", (await mensajesDe(conv.id)).length === totalAntes, `${totalAntes} → ${(await mensajesDe(conv.id)).length}`);

  // Repetido, de un wamid que no existe, y de alguien que no es el autor.
  const primeraHora = marcado?.deletedAt;
  await entrante({ from: TEL, name: nombre, waMessageId: `wamid.revoke1b.${RUN}`, ...borrado(wamidSeVa) });
  const huerfano = await entrante({ from: TEL, name: nombre, waMessageId: `wamid.revoke2.${RUN}`, ...borrado(`wamid.no-existe.${RUN}`) });
  ok("borrar un mensaje que el CRM no tiene contesta 200", huerfano.ok, JSON.stringify(huerfano.json));
  await entrante({ from: OTRO_TEL, name: "Otra persona", waMessageId: `wamid.revoke3.${RUN}`, ...borrado(wamidQueda) });
  await sleep(2500);
  const ms = await mensajesDe(conv.id);
  ok(
    "repetir el borrado no lo cambia",
    ms.find((m) => m.text === textoSeVa)?.deletedAt === primeraHora,
    `${primeraHora} → ${ms.find((m) => m.text === textoSeVa)?.deletedAt}`
  );
  ok("alguien que no es el autor no puede borrar", ms.find((m) => m.text?.startsWith("hola, quiero info"))?.deletedAt === null);
  ok("y nada de eso creó mensajes", ms.length === totalAntes, `${totalAntes} → ${ms.length}`);

  const ahora = (await conversaciones()).find((c) => c.id === conv.id);
  ok("los borrados no suman no leídos", ahora?.unreadCount === noLeidosAntes, `${noLeidosAntes} → ${ahora?.unreadCount}`);
  await sleep(COALESCE + 2500);
  ok("ni despiertan al cerebro", despachosDe(conv.id).length === despachosAntes, `${despachosAntes} → ${despachosDe(conv.id).length}`);

  const busca = await api(`/api/conversations/search-messages?q=${encodeURIComponent("4111 1111")}`);
  if (busca.status === 404) {
    console.log("  (sin la ruta de búsqueda en esta versión: se omite)");
  } else {
    // El cerebro falso repite el texto en su respuesta: esa SÍ se encuentra.
    const ids = (busca.json?.resultados ?? []).map((x) => x.messageId);
    ok(
      "la búsqueda ya no encuentra lo borrado (y sí lo demás)",
      busca.ok && !ids.includes(marcado?.id) && ids.length > 0,
      JSON.stringify(ids)
    );
  }

  console.log("\n== El negocio borra desde el teléfono ==");
  const wamidEco = `wamid.eco.${RUN}`;
  await eco({ to: TEL, type: "text", text: `te paso el precio: 500 ${MARCA}`, waMessageId: wamidEco });
  await hasta(async () => (await mensajesDe(conv.id)).some((m) => m.text?.includes("te paso el precio")));
  await eco({ to: TEL, waMessageId: `wamid.eco-revoke.${RUN}`, ...borrado(wamidEco) });
  const ecoBorrado = await hasta(async () =>
    (await mensajesDe(conv.id)).find((m) => m.text?.includes("te paso el precio") && m.deletedAt)
  );
  ok("su saliente queda borrado", Boolean(ecoBorrado), JSON.stringify(ecoBorrado));
  ok(
    "la lista dice «Mensaje eliminado»",
    await hasta(async () => (await conversaciones()).find((c) => c.id === conv.id)?.preview === "🚫 Mensaje eliminado"),
    (await conversaciones()).find((c) => c.id === conv.id)?.preview
  );
  await eco({ to: TEL, waMessageId: `wamid.eco-revoke-ajeno.${RUN}`, ...borrado(wamidQueda) });
  await sleep(2000);
  ok(
    "un eco no puede borrar un mensaje del cliente",
    (await mensajesDe(conv.id)).find((m) => m.text?.startsWith("hola, quiero info"))?.deletedAt === null
  );

  return { conv, nombre, wamidQueda, idBorrado: marcado?.id };
}

async function bandeja(c) {
  console.log("\n== La bandeja ==");
  if (!c) return;
  const page = await ctx.newPage();
  await page.goto(`${BASE}/inbox?conversation=${c.conv.id}`, { waitUntil: "load" });
  const hilo = page.locator("[data-message-id]");
  ok("el hilo abre", await hasta(async () => (await hilo.count()) > 0, 30000).then(Boolean));
  const eliminados = page.locator("[data-eliminado]");
  ok(
    "las burbujas borradas dicen «Este mensaje fue eliminado»",
    await hasta(async () => (await eliminados.count()) === 2 && (await eliminados.first().innerText()).includes("Este mensaje fue eliminado"), 15000).then(Boolean),
    `count=${await eliminados.count()}`
  );
  const burbuja = page.locator(`[data-message-id="${c.idBorrado}"]`);
  const visible = await burbuja.innerText().catch(() => "");
  ok("y no enseñan el contenido", visible.includes("Este mensaje fue eliminado") && !visible.includes("4111"), visible);
  await page.locator("details[data-original-eliminado] summary").first().click();
  ok(
    "«Ver lo que decía» se lo enseña al equipo",
    await hasta(() => page.locator("details[data-original-eliminado]", { hasText: "4111 1111" }).first().isVisible(), 5000).then(Boolean)
  );

  // En vivo: el cliente borra el otro mensaje con el hilo abierto.
  await entrante({ from: TEL, name: c.nombre, waMessageId: `wamid.revoke-vivo.${RUN}`, ...borrado(c.wamidQueda) });
  ok(
    "un borrado nuevo se pinta en vivo, sin recargar",
    await hasta(async () => (await eliminados.count()) === 3, 15000).then(Boolean),
    `count=${await eliminados.count()}`
  );
  await captura(page, "whatsapp-eliminado.png");
  await page.close();
}

async function main() {
  cerebro = await levantarCerebroFalso({ base: BASE, botKey: BOT_KEY, pensarPorElCrm: false });
  try {
    await preparar();
    const c = await cliente();
    await bandeja(c);
  } catch (err) {
    ok("guion", false, `Error conduciendo el guion: ${err instanceof Error ? err.stack : err}`);
  } finally {
    await apagarAgente(apiFetchLike).catch(() => {});
    await cerebro.esperar?.().catch(() => {});
    await cerebro.apagar().catch(() => {});
    await browser.close();
  }
  console.log(`\n${checks - failures}/${checks} checks en verde`);
  process.exit(failures > 0 ? 1 : 0);
}

main();
