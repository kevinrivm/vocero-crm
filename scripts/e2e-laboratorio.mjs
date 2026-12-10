/**
 * Self-test E2E de comportamiento — el score del Laboratorio dice la verdad
 * (#193 y #211).
 *
 * Corre el Laboratorio REAL dos veces contra el cerebro falso compartido
 * (`scripts/lib/cerebro-falso.mjs`) y el juez del ai-mock:
 *
 *   1. El juez contesta `"sugerencia": null` (como Claude Haiku) para
 *      `pregunton_precios`: el caso queda amarillo, con veredicto, y cuenta en
 *      el score. Antes quedaba `judge_failed` y fuera del número.
 *   2. Entre corridas, el cerebro le deja una ficha al contacto de prueba de
 *      `errores_modismos`. En la segunda corrida, lo que el cerebro lee por
 *      `/api/bot/context` llega en blanco: el cliente simulado no arrastra lo
 *      que «dijo» la vez anterior.
 *   3. A media segunda corrida el cerebro deja de aceptar despachos (422):
 *      esos casos quedan `agent_failed` y cuentan como CERO. El score baja en
 *      vez de subir, y la pantalla lo dice.
 *
 * Uso (configuración estándar de la 036, ver `scripts/lib/cerebro-falso.mjs`):
 *   node --env-file=.env scripts/e2e-laboratorio.mjs
 *   (o `pnpm test:e2e:laboratorio`)
 *
 * Sale con código 1 si algún check falla. Guion: tests/e2e/us4-lab.md.
 */
import postgres from "postgres";
import {
  apagarAgente,
  encenderAgente,
  levantarCerebroFalso,
  urlDelDespacho,
} from "./lib/cerebro-falso.mjs";

const BASE = process.env.APP_BASE_URL ?? "http://localhost:3000";
const BOT_KEY = process.env.BOT_API_KEY ?? "";
const PN = "PN-E2E-1";
/** Una corrida completa son 8 personas con su guion: varios minutos. */
const CORRIDA_MAX_MS = 15 * 60_000;

if (!process.env.DATABASE_URL) {
  console.error("Falta DATABASE_URL: este guion lee los casos de la corrida en la base.");
  process.exit(2);
}
const sql = postgres(process.env.DATABASE_URL, { max: 2, onnotice: () => {} });

let cookie = "";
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
  if (setCookie.length) cookie = setCookie.map((c) => c.split(";")[0]).join("; ");
  const texto = await res.text();
  let json = null;
  try {
    json = texto ? JSON.parse(texto) : null;
  } catch {}
  return { res, json, texto };
}

/** Como el cerebro: con la llave y sin la sesión del operador. */
async function bot(method, path, body) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { "content-type": "application/json", "x-api-key": BOT_KEY },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { res, json: await res.json().catch(() => null) };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Mismo cálculo que `computeScore`: verde 1, amarillo 0.5, rojo 0; agent_failed cuenta como 0. */
function scoreEsperado(cases) {
  const judged = cases.filter((c) => c.status === "done" && c.veredicto);
  const sinRespuesta = cases.filter((c) => c.status === "agent_failed").length;
  const den = judged.length + sinRespuesta;
  if (den === 0) return null;
  const pts = judged.reduce(
    (a, c) => a + (c.veredicto === "verde" ? 1 : c.veredicto === "amarillo" ? 0.5 : 0),
    0
  );
  return Math.round((100 * pts) / den);
}

/**
 * Lanza una corrida y espera a que termine. `alAvanzar(run, cases)` se llama
 * en cada sondeo: sirve para cambiar al cerebro a media corrida.
 */
async function correr(alAvanzar = () => {}) {
  const lanzada = await api("/api/lab/runs", { method: "POST" });
  ok("la corrida arranca (202)", lanzada.res.status === 202, lanzada.texto);
  const runId = lanzada.json?.runId;
  if (!runId) return null;
  const fin = Date.now() + CORRIDA_MAX_MS;
  let ultimo = -1;
  for (;;) {
    await sleep(2000);
    const r = await api(`/api/lab/runs/${runId}`);
    const run = r.json?.run;
    const cases = r.json?.cases ?? [];
    const hechos = cases.filter((c) => !["pending", "running"].includes(c.status)).length;
    if (hechos !== ultimo) {
      ultimo = hechos;
      console.log(`      … ${hechos}/${cases.length} casos`);
    }
    await alAvanzar(run, cases);
    if (run && run.status !== "running" && run.status !== "pending") return { runId, run, cases };
    if (Date.now() > fin) {
      ok("la corrida termina a tiempo", false, `sigue en ${run?.status} tras ${CORRIDA_MAX_MS / 60000} min`);
      return { runId, run, cases };
    }
  }
}

async function convDelCaso(runId, persona) {
  const [fila] = await sql`
    select conversation_id from agent_test_case
    where run_id = ${runId} and persona = ${persona}`;
  return fila?.conversation_id ?? null;
}

// ---------------------------------------------------------------------------

async function main() {
  const cerebro = await levantarCerebroFalso({
    base: BASE,
    botKey: BOT_KEY,
    url: urlDelDespacho(),
    responder: "prueba",
    pensarPorElCrm: false,
    demoraMs: 50,
  });
  try {
    await preparar();
    const primera = await sugerenciaNula();
    await fichaYAgenteCaido(cerebro, primera);
  } catch (err) {
    ok("guion", false, `Error conduciendo el guion: ${err instanceof Error ? err.stack : err}`);
  } finally {
    await api("/api/dev/ai-mock/v1/chat/completions?juezSugerenciaNula=0").catch(() => {});
    if (cookie) await apagarAgente(api).catch(() => {});
    await cerebro.apagar().catch(() => {});
    await sql.end();
  }
  console.log(`\n${checks - failures}/${checks} checks en verde`);
  process.exit(failures > 0 ? 1 : 0);
}

async function preparar() {
  console.log("== Setup ==");
  const email = "e2e@vocero.test";
  const password = "password-e2e-123";
  let su = await api("/api/auth/sign-up/email", {
    method: "POST",
    body: JSON.stringify({ email, password, name: "Operador E2E" }),
  });
  if (!su.res.ok) {
    su = await api("/api/auth/sign-in/email", { method: "POST", body: JSON.stringify({ email, password }) });
  }
  ok("registro o login del operador", su.res.ok, su.texto);
  const conn = await api("/api/settings/whatsapp", {
    method: "PUT",
    body: JSON.stringify({ wabaId: "WABA-E2E", phoneNumberId: PN, token: "tok-e2e" }),
  });
  ok("conexión de WhatsApp guardada (wa-mock)", conn.res.ok, conn.texto);
  const enc = await encenderAgente(api);
  ok("el interruptor del Agente se enciende (cerebro falso sano)", enc.res.ok, `${enc.res.status} ${enc.texto}`);
  const lab = await api("/api/lab/runs");
  ok("el Laboratorio ve al cerebro y a la IA", lab.json?.brainConnected === true && lab.json?.aiConfigured === true, lab.texto);
}

async function sugerenciaNula() {
  console.log("\n== 1 · #193: el juez manda `sugerencia: null` ==");
  const mock = await api("/api/dev/ai-mock/v1/chat/completions?juezSugerenciaNula=1");
  ok("el juez del mock contesta como Haiku", mock.json?.juezSugerenciaNula === true, mock.texto);

  const r = await correr();
  if (!r) return null;
  const { run, cases } = r;
  ok("la corrida termina en done", run?.status === "done", JSON.stringify(run));
  const pregunton = cases.find((c) => c.persona === "pregunton_precios");
  ok(
    "el caso con `sugerencia: null` tiene veredicto (amarillo), no judge_failed",
    pregunton?.status === "done" && pregunton?.veredicto === "amarillo",
    JSON.stringify({ status: pregunton?.status, veredicto: pregunton?.veredicto })
  );
  ok(
    "su hallazgo llega sin sugerencia (null se guarda como ausente)",
    pregunton?.hallazgos?.length === 1 && pregunton.hallazgos[0].sugerencia === undefined,
    JSON.stringify(pregunton?.hallazgos)
  );
  ok("ningún caso quedó judge_failed", !cases.some((c) => c.status === "judge_failed"), cases.map((c) => c.status).join(","));
  ok(
    "el score cuenta al amarillo",
    run?.score === scoreEsperado(cases) && run.score < 100,
    `score=${run?.score} esperado=${scoreEsperado(cases)}`
  );
  return r;
}

async function fichaYAgenteCaido(cerebro, primera) {
  console.log("\n== 2 · #193: el contacto de prueba no arrastra la ficha ==");
  if (!primera) {
    ok("hay una primera corrida de la que partir", false);
    return;
  }
  const convAntes = await convDelCaso(primera.runId, "errores_modismos");
  const puesta = await bot("PUT", "/api/bot/ficha", {
    conversationId: convAntes,
    ficha: { mascota: "perro", presupuesto: "alto" },
  });
  ok("el cerebro le deja una ficha al contacto de prueba", puesta.res.ok, JSON.stringify(puesta.json));
  const leida = await bot("GET", `/api/bot/context?conversationId=${convAntes}`);
  ok("…y el contexto la trae", leida.json?.contact?.ficha?.mascota === "perro", JSON.stringify(leida.json?.contact));

  console.log("\n== 3 · #211: casos sin respuesta del agente cuentan como cero ==");
  await api("/api/dev/ai-mock/v1/chat/completions?juezSugerenciaNula=0");
  let caido = false;
  const r = await correr(async (_run, cases) => {
    // Tras dos casos terminados, el cerebro deja de aceptar despachos.
    const hechos = cases.filter((c) => !["pending", "running"].includes(c.status)).length;
    if (!caido && hechos >= 2) {
      caido = true;
      cerebro.estado.modo = "422";
      console.log("      (el cerebro empieza a rechazar los despachos con 422)");
    }
  });
  cerebro.estado.modo = "ok";
  if (!r) return;
  const { runId, run, cases } = r;

  const convDespues = await convDelCaso(runId, "errores_modismos");
  ok("la segunda corrida abre otra conversación", convDespues && convDespues !== convAntes, `${convAntes} → ${convDespues}`);
  const ctx = await bot("GET", `/api/bot/context?conversationId=${convDespues}`);
  ok(
    "lo que el cerebro lee en la segunda corrida llega sin la ficha anterior",
    ctx.res.ok &&
      ctx.json?.contact?.ficha !== undefined &&
      Object.keys(ctx.json.contact.ficha).length === 0,
    JSON.stringify(ctx.json?.contact)
  );
  const [contacto] = await sql`
    select c.ficha, c.archived_at from contact c
    join conversation v on v.contact_id = c.id where v.id = ${convDespues}`;
  ok("el contacto de prueba sigue archivado y sin ficha", contacto?.ficha === null && contacto?.archived_at !== null, JSON.stringify(contacto));

  const fallidos = cases.filter((c) => c.status === "agent_failed");
  const verdes = cases.filter((c) => c.status === "done");
  ok("hubo casos sin respuesta del agente", fallidos.length > 0, cases.map((c) => c.status).join(","));
  ok("…y casos que sí contestó", verdes.length > 0, cases.map((c) => c.status).join(","));
  ok("la corrida termina en done (no todos fallaron)", run?.status === "done", JSON.stringify(run));
  const soloJuzgados = scoreEsperado(cases.filter((c) => c.status !== "agent_failed"));
  ok(
    "el score cuenta los casos sin respuesta como cero",
    run?.score === scoreEsperado(cases),
    `score=${run?.score} esperado=${scoreEsperado(cases)}`
  );
  ok(
    "…y por eso queda por debajo del de solo los evaluados (antes salía igual o mayor)",
    typeof run?.score === "number" && soloJuzgados !== null && run.score < soloJuzgados,
    `score=${run?.score} solo evaluados=${soloJuzgados}`
  );
  ok("el error de la corrida dice qué no contestó", typeof run?.error === "string" && run.error.length > 0, run?.error);
}

main();
