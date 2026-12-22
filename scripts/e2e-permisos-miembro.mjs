/**
 * Self-test E2E — qué puede cambiar un `member` y qué solo quien configura.
 * Guion: tests/e2e/us-permisos-miembro.md.
 *
 * Contra la app viva con la configuración estándar de
 * `scripts/lib/cerebro-falso.mjs` (mocks, `AGENDA=on`) y una base limpia:
 *
 *   1. API: el miembro recibe 403 en cada escritura de configuración y nada
 *      cambia; el propietario y un `admin` sí pueden.
 *   2. Lo del día a día sigue abierto: leer, dar de alta un contacto,
 *      mover un trato y sincronizar plantillas.
 *   3. Pantallas: el miembro no ve los botones que darían 403; quien
 *      configura sí. También en portugués.
 *   4. Equipo: el propietario nombra y quita un administrador; nadie más
 *      puede, ni por las rutas de Better Auth. El permiso llega y se va con la
 *      misma sesión, también para sus llaves de API y el MCP.
 *
 * Uso: node --env-file=<env> scripts/e2e-permisos-miembro.mjs
 * Sale con 1 si algún check falla. Las capturas van a .tmp/.
 */
import { mkdirSync } from "node:fs";
import postgres from "postgres";
import { chromium } from "playwright";
import { levantarCerebroFalso } from "./lib/cerebro-falso.mjs";

const BASE = (process.env.APP_BASE_URL ?? "http://localhost:3000").replace(/\/+$/, "");
const EMAIL = process.env.E2E_EMAIL ?? "e2e@vocero.test";
const PASSWORD = process.env.E2E_PASSWORD ?? "password-e2e-123";
const RUN = Date.now().toString(36);
const sql = postgres(process.env.DATABASE_URL, { max: 1, onnotice: () => {} });

let failures = 0;
let checks = 0;
function ok(name, cond, extra = "") {
  checks++;
  if (cond) console.log(`  OK  ${name}`);
  else {
    failures++;
    console.log(`  FALLA  ${name}${extra ? ` — ${String(extra).slice(0, 300)}` : ""}`);
  }
}

const browser = await chromium.launch();
/** Una persona: su navegador y su API comparten la cookie. */
async function persona(locale = "es") {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await ctx.addCookies([{ name: "vocero-locale", value: locale, url: BASE }]);
  const api = async (path, method = "GET", data) => {
    const r = await ctx.request.fetch(`${BASE}${path}`, { method, data, headers: { origin: BASE } });
    const texto = await r.text();
    let json = null;
    try {
      json = JSON.parse(texto);
    } catch {}
    return { status: r.status(), json, texto };
  };
  return { ctx, api };
}
const entrar = (p, email, password) => p.api("/api/auth/sign-in/email", "POST", { email, password });

mkdirSync(".tmp", { recursive: true });
const cerebro = await levantarCerebroFalso({ base: BASE, botKey: process.env.BOT_API_KEY });

try {
  console.log("== Preparación ==");
  const duena = await persona();
  let r = await duena.api("/api/auth/sign-up/email", "POST", { email: EMAIL, password: PASSWORD, name: "Dueña" });
  if (r.status !== 200) r = await entrar(duena, EMAIL, PASSWORD);
  ok("entra la dueña", r.status === 200, r.texto);
  await duena.api("/api/settings/whatsapp", "PUT", { wabaId: "WABA-PERM", phoneNumberId: "PN-PERM", token: "tok-perm" });

  const cuentas = {};
  const correos = {};
  for (const quien of ["miembro", "admin"]) {
    const email = `${quien}-${RUN}@vocero.test`;
    const password = `password-${quien}-e2e`;
    r = await duena.api("/api/settings/team", "POST", { name: quien, email, password });
    ok(`alta de ${quien}`, r.status === 201, r.texto);
    correos[quien] = email;
    cuentas[quien] = await persona();
    r = await entrar(cuentas[quien], email, password);
    ok(`entra ${quien}`, r.status === 200, r.texto);
  }
  const { miembro, admin } = cuentas;

  console.log("\n== Equipo: nombrar un administrador ==");
  const equipo = async () => Object.fromEntries((await duena.api("/api/settings/team")).json.members.map((m) => [m.email, m]));
  const gente = await equipo();
  const idDe = { miembro: gente[correos.miembro].id, admin: gente[correos.admin].id, duena: gente[EMAIL].id };
  const roles = async () => (await sql`select id, role from member order by id`).map((m) => `${m.id}:${m.role}`).join();
  const rol = (p, id, role) => p.api(`/api/settings/team/${id}`, "PATCH", { role });
  /** Ajustes → Equipo como lo ve cada quien; `accion` pulsa el botón de una persona. */
  const pantallaEquipo = async (quien, nombre, { ancho = 1280, accion } = {}) => {
    const page = await quien.ctx.newPage();
    await page.setViewportSize({ width: ancho, height: 844 });
    await page.goto(`${BASE}/settings/team`, { timeout: 60000 });
    const fila = (correo) => page.locator(`[data-miembro="${correo}"]`);
    await fila(EMAIL).waitFor({ timeout: 20000 });
    if (accion) {
      await fila(accion.correo).getByRole("button", { name: accion.boton }).click();
      await page.getByRole("status").waitFor({ timeout: 10000 });
    }
    const v = {
      filas: Object.fromEntries(await Promise.all(
        [["duena", EMAIL], ["admin", correos.admin], ["miembro", correos.miembro]].map(async ([k, c]) => [k, (await fila(c).innerText()).split("\n").map((x) => x.trim()).filter((x, i, todas) => x && i > todas.indexOf(c)).join(" | ")])
      )),
      alta: (await page.locator("#team-email").count()) > 0,
      explica: (await page.getByText(/^Un administrador puede cambiar la configuración|^Um administrador pode alterar as configurações/).count()) > 0,
      aviso: accion ? await page.getByRole("status").innerText() : "",
      desborda: await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth),
    };
    await page.screenshot({ path: `.tmp/permisos-equipo-${nombre}.png`, fullPage: true });
    await page.close();
    return v;
  };

  r = await admin.api("/api/kb", "POST", { kind: "block", content: "antes" });
  ok("antes de nombrarlo no configura → 403", r.status === 403, `${r.status} ${r.texto}`);
  let e = await pantallaEquipo(duena, "duena-nombra", { accion: { correo: correos.admin, boton: "Hacer administrador" } });
  ok("la dueña lo nombra desde la pantalla", e.filas.admin === "Administrador | Quitar administrador" && e.filas.miembro === "Miembro | Hacer administrador" && e.filas.duena === "Propietario" && /ya vale/.test(e.aviso) && e.explica && e.alta, JSON.stringify(e));
  r = await admin.api("/api/kb", "POST", { kind: "block", content: "ya configura" });
  ok("con la misma sesión, ya configura → 201", r.status === 201, `${r.status} ${r.texto}`);
  await sql`delete from kb_entry`;
  const ptEquipo = await persona("pt-BR");
  await ptEquipo.ctx.addCookies((await admin.ctx.cookies()).filter((c) => c.name !== "vocero-locale"));
  const [ea, em, ep] = await Promise.all([pantallaEquipo(admin, "admin"), pantallaEquipo(miembro, "miembro"), pantallaEquipo(ptEquipo, "admin-pt", { ancho: 390 })]);
  ok("el admin y el miembro ven los roles, sin botones ni alta", [ea, em].every((x) => x.filas.duena === "Propietario" && x.filas.admin === "Administrador" && x.filas.miembro === "Miembro" && !x.alta && x.explica), JSON.stringify([ea, em]));
  ok("en portugués también", ep.filas.duena === "Proprietário" && ep.filas.admin === "Administrador" && ep.filas.miembro === "Membro" && !ep.alta && ep.explica && !ep.desborda, JSON.stringify(ep));

  console.log("\n== Equipo: lo que no se puede ==");
  const rolesAntes = await roles();
  for (const [quien, p] of [["admin", admin], ["miembro", miembro]]) {
    for (const [aQuien, id, role] of [["al miembro", idDe.miembro, "admin"], ["al admin", idDe.admin, "member"], ["a la dueña", idDe.duena, "member"]]) {
      r = await rol(p, id, role);
      ok(`${quien}: cambiarle el rol ${aQuien} → 403`, r.status === 403 && r.json?.error?.code === "forbidden", `${r.status} ${r.texto}`);
    }
  }
  r = await rol(duena, idDe.miembro, "owner");
  ok("dueña: dar el rol de propietario → 422", r.status === 422, `${r.status} ${r.texto}`);
  r = await rol(duena, idDe.duena, "member");
  ok("dueña: cambiar su propio rol → 409", r.status === 409 && r.json?.error?.code === "owner_role", `${r.status} ${r.texto}`);
  r = await rol(duena, "mem_no_existe", "admin");
  ok("dueña: alguien que no existe → 404", r.status === 404, `${r.status} ${r.texto}`);
  await sql`insert into organization (id, name, slug, created_at) values ('org_ajena', 'Ajena', 'ajena', now())`;
  await sql`insert into "user" (id, name, email, email_verified, created_at, updated_at) values ('usr_ajeno', 'Ajeno', ${`ajeno-${RUN}@vocero.test`}, false, now(), now())`;
  await sql`insert into member (id, organization_id, user_id, role) values ('mem_ajeno', 'org_ajena', 'usr_ajeno', 'member')`;
  r = await rol(duena, "mem_ajeno", "admin");
  const [ajeno] = await sql`select role from member where id = 'mem_ajeno'`;
  ok("dueña: alguien de otra organización → 404 y sigue igual", r.status === 404 && ajeno.role === "member", `${r.status} ${r.texto}`);
  await sql`delete from organization where id = 'org_ajena'`;
  await sql`delete from "user" where id = 'usr_ajeno'`;
  const [{ organization_id: orgId }] = await sql`select organization_id from member limit 1`;
  for (const [ruta, data] of [
    ["update-member-role", { memberId: idDe.miembro, role: "admin", organizationId: orgId }],
    ["remove-member", { memberIdOrEmail: idDe.miembro, organizationId: orgId }],
    ["invite-member", { email: "otro@vocero.test", role: "admin", organizationId: orgId }],
    ["create", { name: "Otra", slug: `otra-${RUN}` }],
  ]) {
    for (const [quien, p] of [["admin", admin], ["dueña", duena]]) {
      r = await p.api(`/api/auth/organization/${ruta}`, "POST", data);
      ok(`${quien}: Better Auth ${ruta} → 404`, r.status === 404, `${r.status} ${r.texto}`);
    }
  }
  ok("nadie cambió de rol ni salió del equipo", (await roles()) === rolesAntes);

  // Va primero: la demostración solo se carga sobre una base vacía.
  console.log("\n== La demostración, con la base vacía ==");
  const bandejaVacia = async (quien) => {
    const page = await quien.ctx.newPage();
    await page.goto(`${BASE}/inbox`, { timeout: 60000 });
    await page.getByText("Sin conversaciones todavía").first().waitFor({ timeout: 20000 });
    const n = await page.getByRole("button", { name: "Cargar datos de demostración" }).count();
    await page.close();
    return n > 0;
  };
  const [demoMiembro, demoAdmin] = await Promise.all([bandejaVacia(miembro), bandejaVacia(admin)]);
  ok("pantalla: cargar la demostración — el admin sí, el miembro no", demoAdmin && !demoMiembro, JSON.stringify({ demoAdmin, demoMiembro }));
  r = await miembro.api("/api/seed/demo", "POST");
  ok("miembro: cargar la demostración → 403", r.status === 403 && r.json?.error?.code === "forbidden", `${r.status} ${r.texto}`);
  ok("no entró ningún contacto", (await sql`select count(*)::int as n from contact`)[0].n === 0);
  r = await admin.api("/api/seed/demo", "POST");
  ok("admin: cargar la demostración → 200", r.status === 200, `${r.status} ${r.texto}`);
  // El resto del guion mira la pantalla de Plantillas vacía.
  await sql`delete from template`;

  // Una corrida terminada con una sugerencia, para no gastar una de verdad.
  const [org] = await sql`select id from organization limit 1`;
  const runId = `run_perm_${RUN}`;
  const caseId = `case_perm_${RUN}`;
  await sql`insert into agent_test_run (id, organization_id, status, score, finished_at) values (${runId}, ${org.id}, 'done', 50, now())`;
  await sql`insert into agent_test_case (id, organization_id, run_id, persona, veredicto, status, transcript, hallazgos)
    values (${caseId}, ${org.id}, ${runId}, 'preguntona', 'amarillo', 'done', ${sql.json([{ role: "cliente", text: "¿Hacen envíos?" }])},
    ${sql.json([{ tipo: "fuera_de_kb", evidencia: "No supo de envíos", sugerencia: { pregunta: "¿Hacen envíos?", respuesta: "Sí" } }])})`;

  const kb = (await duena.api("/api/kb", "POST", { kind: "qa", question: "¿Horario?", answer: "De 9 a 6" })).json?.entry;
  const etapa = (await duena.api("/api/pipeline/stages", "POST", { name: `Etapa ${RUN}` })).json?.stage;
  ok("la dueña crea conocimiento y etapa", Boolean(kb?.id && etapa?.id));

  /** Todo lo que se puede configurar aquí, junto: si cambia algo, se nota. */
  const foto = async () => {
    const [f] = await sql`select
      (select json_agg(p order by p.id) from (select id, enabled, name, instructions, tools from agent_profile) p) as perfil,
      (select json_agg(k order by k.id) from (select id, question, answer from kb_entry) k) as kb,
      (select json_agg(s order by s.id) from (select id, name, position from pipeline_stage) s) as etapas,
      (select json_agg(c) from calendar_settings c) as agenda,
      (select count(*)::int from template) as plantillas,
      (select count(*)::int from contact) as contactos,
      (select count(*)::int from agent_test_run) as corridas`;
    return JSON.stringify(f);
  };

  /** Las escrituras de configuración, sobre los objetos que se le pasen. */
  const escrituras = (kbId, etapaId, sufijo) => [
    ["comportamiento del agente", "/api/agent/profile", "PUT", { instructions: `De ${sufijo}` }, 200],
    ["sector del negocio", "/api/agent/profile", "PUT", { sector: "general" }, 200],
    ["encender el agente", "/api/agent/profile", "PUT", { enabled: true }, 200],
    ["apagar el agente", "/api/agent/profile", "PUT", { enabled: false }, 200],
    ["crear conocimiento", "/api/kb", "POST", { kind: "block", content: `De ${sufijo}` }, 201],
    ["editar conocimiento", `/api/kb/${kbId}`, "PATCH", { answer: `De ${sufijo}` }, 200],
    ["borrar conocimiento", `/api/kb/${kbId}`, "DELETE", undefined, 200],
    ["aplicar una sugerencia", "/api/lab/suggestions/apply", "POST", { caseId, hallazgoIndex: 0, pregunta: "¿Envíos?", respuesta: "Sí" }, 201],
    ["crear etapa", "/api/pipeline/stages", "POST", { name: `De ${sufijo}` }, 201],
    ["renombrar etapa", `/api/pipeline/stages/${etapaId}`, "PATCH", { name: `R ${sufijo}` }, 200],
    ["borrar etapa", `/api/pipeline/stages/${etapaId}`, "DELETE", undefined, 200],
    ["horario de la agenda", "/api/calendar/settings", "PUT", { slotMinutes: 45 }, 200],
    ["crear plantilla", "/api/templates", "POST", { name: `perm_${sufijo}_${RUN}`, language: "es_MX", category: "UTILITY", body: "Hola, tu pedido está listo." }, 201],
    ["importar contactos", "/api/contacts/import", "POST", { contacts: [{ name: "Importado", phone: `+52 55 ${sufijo === "admin" ? "4321" : "1234"} ${String(Date.now()).slice(-4)}` }] }, 200],
    ["correr el Laboratorio", "/api/lab/runs", "POST", undefined, 202],
  ];

  console.log("\n== API: el miembro no cambia la configuración ==");
  const antes = await foto();
  for (const [nombre, path, method, data] of escrituras(kb.id, etapa.id, "miembro")) {
    r = await miembro.api(path, method, data);
    ok(`miembro: ${nombre} → 403`, r.status === 403 && r.json?.error?.code === "forbidden", `${r.status} ${r.texto}`);
  }
  // Las que ya estaban cerradas.
  for (const [nombre, path, data] of [
    ["cargar un rol", "/api/agent/profile/preset", { role: "calificador" }],
    ["crear respuesta rápida", "/api/quick-replies", { atajo: "mio", texto: "x" }],
  ]) {
    r = await miembro.api(path, "POST", data);
    ok(`miembro: ${nombre} → 403`, r.status === 403, `${r.status} ${r.texto}`);
  }
  ok("nada cambió en la base", (await foto()) === antes);

  console.log("\n== API: lo del día a día sigue abierto ==");
  for (const path of ["/api/agent/profile", "/api/kb", "/api/pipeline/stages", "/api/calendar/settings", "/api/templates", "/api/quick-replies", "/api/lab/runs", `/api/lab/runs/${runId}`]) {
    r = await miembro.api(path);
    ok(`miembro: lee ${path.replace(runId, "<corrida>")}`, r.status === 200, `${r.status} ${r.texto}`);
  }
  r = await miembro.api("/api/templates/sync", "POST");
  ok("miembro: sincroniza plantillas", r.status === 200, `${r.status} ${r.texto}`);
  r = await miembro.api("/api/contacts", "POST", { name: "Ana Permisos", phone: `5255876${String(Date.now()).slice(-5)}`, stageId: etapa.id });
  ok("miembro: da de alta un contacto", r.status === 201, `${r.status} ${r.texto}`);
  const tablero = await miembro.api("/api/pipeline/board");
  const lead = tablero.json?.leads?.find((l) => l.stageId === etapa.id);
  const otra = tablero.json?.stages?.find((s) => s.kind === "open" && s.id !== etapa.id);
  r = lead && otra ? await miembro.api(`/api/pipeline/leads/${lead.id}`, "PATCH", { stageId: otra.id, position: 0 }) : { status: 0, texto: "sin trato que mover" };
  ok("miembro: mueve un trato", r.status === 200, `${r.status} ${r.texto}`);

  console.log("\n== Pantallas ==");
  /** Qué control de configuración se ve en cada pantalla. */
  const mirar = async (quien, nombre, pt = false) => {
    const page = await quien.ctx.newPage();
    const ver = async (ruta, listo) => {
      await page.goto(`${BASE}${ruta}`, { timeout: 60000 });
      await page.getByText(listo).first().waitFor({ timeout: 20000 });
      await page.screenshot({ path: `.tmp/permisos-${nombre}${ruta.replaceAll("/", "-")}.png`, fullPage: true });
    };
    const hay = (rol, texto) => page.getByRole(rol, { name: texto }).count().then((n) => n > 0);
    const v = {};
    // Cada espera es a los DATOS, no al marco: si no, «no hay botón» podría
    // querer decir «aún no cargaba».
    await ver("/agent", "¿Horario?");
    v.guardarAgente = await hay("button", pt ? "Salvar comportamento" : "Guardar comportamiento");
    v.agregarConocimiento = await hay("button", pt ? /Adicionar P\/R/ : /Agregar P\/R/);
    v.borrarConocimiento = await page.locator("main li button svg.lucide-trash-2, li button svg.lucide-trash2").count().then((n) => n > 0);
    v.cargarRol = await hay("button", pt ? /Carregar/ : /Cargar el rol/);
    v.instruccionesEditables = await page.locator("#agent-instructions").isEnabled();
    v.sectorEditable = await page.locator("#agent-sector").isEnabled();
    v.interruptores = await page.getByRole("switch").evaluateAll((els) => els.some((e) => !e.disabled));
    v.avisoAgente = await page.locator("[data-solo-lectura]").count().then((n) => n > 0);
    await ver("/pipeline", `Etapa ${RUN}`);
    v.gestionarEtapas = await hay("button", pt ? /Gerenciar etapas/ : /Gestionar etapas/);
    await ver("/contacts", "Ana Permisos");
    v.importar = await hay("button", "Importar");
    v.nuevoContacto = await hay("button", pt ? "Novo contato" : "Nuevo contacto");
    await ver("/lab", "50");
    v.correrLab = await hay("button", pt ? "Executar avaliação" : "Correr evaluación");
    await page.locator("main button, button").filter({ hasText: /preguntona|Preguntona/ }).first().click({ timeout: 10000 }).catch(() => {});
    await page.getByText("No supo de envíos").first().waitFor({ timeout: 10000 });
    v.aplicarSugerencia = await hay("button", pt ? "Adicionar ao conhecimento" : "Agregar al conocimiento");
    await ver("/settings/calendar", pt ? "Horário de atendimento" : "Horario de atención");
    v.guardarAgenda = await hay("button", pt ? "Salvar" : "Guardar");
    v.quitarFranja = await hay("button", pt ? "Remover faixa" : "Quitar franja");
    v.agendaEditable = await page.locator("#slot").isEnabled();
    v.avisoAgenda = await page.locator("[data-solo-lectura]").count().then((n) => n > 0);
    await ver("/settings/templates", pt ? "Você ainda não tem modelos" : "Todavía no tienes plantillas");
    v.nuevaPlantilla = await hay("button", pt ? "Novo modelo" : "Nueva plantilla");
    v.primeraPlantilla = await hay("button", pt ? "Criar meu primeiro modelo" : "Crear mi primera plantilla");
    v.textoPlantillas = await page.getByText(pt ? /Eles são criados pelo proprietário/ : /Las crea el propietario o un administrador/).count().then((n) => n > 0);
    await page.close();
    return v;
  };
  const miembroPt = await persona("pt-BR");
  // La misma sesión en otro idioma: iniciar otra gastaría del tope de intentos.
  await miembroPt.ctx.addCookies((await miembro.ctx.cookies()).filter((c) => c.name !== "vocero-locale"));
  const [vm, va, vp] = await Promise.all([mirar(miembro, "miembro"), mirar(admin, "admin"), mirar(miembroPt, "miembro-pt", true)]);

  const DE_CONFIGURAR = {
    guardarAgente: "guardar el comportamiento",
    agregarConocimiento: "agregar conocimiento",
    borrarConocimiento: "borrar conocimiento",
    cargarRol: "cargar un rol",
    instruccionesEditables: "editar las instrucciones",
    sectorEditable: "cambiar el sector del negocio",
    interruptores: "los interruptores del agente",
    gestionarEtapas: "gestionar etapas",
    importar: "importar contactos",
    correrLab: "correr una evaluación",
    aplicarSugerencia: "agregar una sugerencia al conocimiento",
    guardarAgenda: "guardar la agenda",
    agendaEditable: "editar la agenda",
    quitarFranja: "quitar una franja",
    nuevaPlantilla: "crear una plantilla",
    primeraPlantilla: "crear la primera plantilla",
  };
  for (const [clave, nombre] of Object.entries(DE_CONFIGURAR)) {
    ok(`pantalla: ${nombre} — el admin sí, el miembro no (es y pt-BR)`, va[clave] && !vm[clave] && !vp[clave], JSON.stringify({ admin: va[clave], miembro: vm[clave], pt: vp[clave] }));
  }
  ok("pantalla: el miembro sigue viendo «Nuevo contacto»", vm.nuevoContacto && vp.nuevoContacto);
  ok("pantalla: el aviso de solo lectura es solo para el miembro", vm.avisoAgente && vm.avisoAgenda && vp.avisoAgente && !va.avisoAgente && !va.avisoAgenda);
  ok("pantalla: sin plantillas, el miembro lee quién las crea", vm.textoPlantillas && vp.textoPlantillas && !va.textoPlantillas);

  console.log("\n== API: quien configura sí puede ==");
  for (const [quien, p] of [["dueña", duena], ["admin", admin]]) {
    const k = (await p.api("/api/kb", "POST", { kind: "qa", question: "¿P?", answer: "R" })).json?.entry;
    const e = (await p.api("/api/pipeline/stages", "POST", { name: `${quien} ${RUN}` })).json?.stage;
    for (const [nombre, path, method, data, espera] of escrituras(k?.id, e?.id, quien === "dueña" ? "duena" : quien)) {
      r = await p.api(path, method, data);
      ok(`${quien}: ${nombre} → ${espera}`, r.status === espera, `${r.status} ${r.texto}`);
    }
    // La corrida queda en marcha y solo cabe una a la vez: se cierra a mano.
    await sql`update agent_test_run set status = 'failed', finished_at = now() where status = 'running'`;
  }

  console.log("\n== Equipo: quitar al administrador ==");
  const llave = (await admin.api("/api/settings/api-keys", "POST", { name: "Del admin", scopes: ["read", "operate", "configure"] })).json?.secret;
  const conLlave = async (path, method = "GET", data) => {
    const res = await fetch(`${BASE}/api/v1${path}`, { method, headers: { authorization: `Bearer ${llave}`, "content-type": "application/json", accept: "application/json, text/event-stream" }, body: data ? JSON.stringify(data) : undefined });
    return { status: res.status, json: await res.json().catch(() => null) };
  };
  const herramientas = async () => ((await conLlave("/mcp", "POST", { jsonrpc: "2.0", id: 1, method: "tools/list" })).json?.result?.tools ?? []).map((t) => t.name);
  const alcance = async () => {
    const h = await herramientas();
    const llamada = (await conLlave("/mcp", "POST", { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "update_agent_config", arguments: { name: "Nea" } } })).json?.result;
    return { mcpEjecuta: Boolean(llamada) && !llamada.isError, lee: (await conLlave("/contacts")).status, configura: (await conLlave("/knowledge")).status, mcpLee: h.includes("search_contacts"), mcpConfigura: h.includes("update_agent_config") };
  };
  const conRol = await alcance();
  ok("su llave configura por la API y el MCP", conRol.lee === 200 && conRol.configura === 200 && conRol.mcpLee && conRol.mcpConfigura && conRol.mcpEjecuta, JSON.stringify(conRol));
  for (const [nombre, path, method, data] of [
    ["los canales", "/api/settings/instagram", "PUT", {}],
    ["la marca", "/api/settings/branding", "PUT", {}],
    ["dar de alta gente", "/api/settings/team", "POST", { name: "x", email: "x@vocero.test", password: "password-x-123" }],
  ]) {
    r = await admin.api(path, method, data);
    ok(`admin: ${nombre} sigue siendo del propietario → 403`, r.status === 403, `${r.status} ${r.texto}`);
  }
  e = await pantallaEquipo(duena, "duena-quita-celular", { ancho: 390, accion: { correo: correos.admin, boton: "Quitar administrador" } });
  ok("la dueña lo quita desde el celular", e.filas.admin === "Miembro | Hacer administrador" && !e.desborda, JSON.stringify(e));
  const antesDeQuitar = await foto();
  for (const [nombre, path, method, data] of escrituras("kb_x", "stg_x", "exadmin")) {
    r = await admin.api(path, method, data);
    ok(`ya sin el rol: ${nombre} → 403`, r.status === 403, `${r.status} ${r.texto}`);
  }
  ok("nada cambió en la base", (await foto()) === antesDeQuitar);
  r = await admin.api("/api/settings/api-keys");
  ok("ya sin el rol: ni ve las llaves → 403", r.status === 403, `${r.status} ${r.texto}`);
  const sinRol = await alcance();
  ok("su llave deja de configurar y sigue leyendo", sinRol.lee === 200 && sinRol.configura === 403 && sinRol.mcpLee && !sinRol.mcpConfigura && !sinRol.mcpEjecuta, JSON.stringify(sinRol));
} catch (err) {
  failures++;
  console.error("  FALLA  el guion se interrumpió:", err);
} finally {
  await browser.close();
  await sql.end();
  await cerebro?.cerrar?.();
}

console.log(`\n${checks - failures}/${checks} checks en verde`);
process.exit(failures ? 1 : 0);
