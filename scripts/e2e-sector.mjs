/**
 * Self-test E2E — 067: el sector del negocio, en la pantalla Agente.
 *
 * Hace de cerebro (un `/health` falso en el puerto de BRAIN_DISPATCH_URL) y
 * conduce el navegador: elegir el sector, que llegue al cerebro y sobreviva a
 * recargar, el aviso cuando el cerebro no lo conoce, un guardado que falla, y
 * la pantalla en portugués y en celular.
 *
 * Uso: app corriendo (`next dev`) con BOT_API_KEY y BRAIN_DISPATCH_URL local, y
 * una base limpia (registra a la primera persona);
 *   node --env-file=.env scripts/e2e-sector.mjs
 */
import { createServer } from "node:http";
import { mkdirSync } from "node:fs";
import { chromium } from "playwright";

const BASE = process.env.APP_BASE_URL ?? "http://localhost:3000";
const cerebro = new URL(process.env.BRAIN_DISPATCH_URL ?? "");
let fallas = 0;
let total = 0;
function ok(nombre, cond, extra = "") {
  total++;
  if (!cond) fallas++;
  console.log(`  ${cond ? "OK  " : "FAIL"} ${nombre}${cond || !extra ? "" : ` — ${extra}`}`);
}

let salud = { status: "ok", version: "2.0.1", mode: "estándar" };
const falso = createServer((_, res) => {
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify(salud));
});
await new Promise((r) => falso.listen(Number(cerebro.port), cerebro.hostname, r));
mkdirSync(".tmp", { recursive: true });
const browser = await chromium.launch();
/** El CRM guarda la respuesta del /health 15 s. */
const nuevaSalud = async (s) => {
  salud = s;
  await new Promise((r) => setTimeout(r, 15_500));
};

try {
  const ctx = await browser.newContext({ locale: "es-MX", viewport: { width: 1280, height: 900 } });
  const alta = await ctx.request.post(`${BASE}/api/auth/sign-up/email`, {
    headers: { origin: BASE },
    data: { email: "e2e-sector@vocero.test", password: "password-e2e-123", name: "Dueña Sector" },
  });
  ok("registro de la dueña", alta.ok(), String(alta.status()));
  const delCerebro = async () =>
    (await (await ctx.request.get(`${BASE}/api/bot/profile`, { headers: { "x-api-key": process.env.BOT_API_KEY ?? "" } })).json()).profile.sector;

  const page = await ctx.newPage();
  const errores = [];
  page.on("pageerror", (e) => errores.push(e.message));
  const abrir = async (p = page) => {
    await p.goto(`${BASE}/agent`, { timeout: 60_000 });
    await p.locator("#agent-sector").waitFor({ timeout: 20_000 });
  };
  const select = page.locator("#agent-sector");
  const aviso = page.locator("[data-sector-aviso]");

  await abrir();
  ok("sin elegir nada, General", (await select.inputValue()) === "general");
  ok("en General no hay aviso", (await aviso.count()) === 0);

  await select.selectOption({ label: "Salud y estética" });
  await page.getByText("El agente no diagnostica, no promete resultados").waitFor({ timeout: 10_000 });
  await page.getByText("Guardado ✓").waitFor({ timeout: 10_000 });
  ok("elegirlo lo guarda y llega al cerebro", (await delCerebro()) === "estetica_salud");
  ok("el select no regresa al valor anterior", (await select.inputValue()) === "estetica_salud");
  await aviso.waitFor({ timeout: 10_000 });
  ok("un cerebro que no anuncia el sector: avisa", /no confirma que conozca este sector/.test(await aviso.innerText()));
  await select.scrollIntoViewIfNeeded();
  await page.screenshot({ path: ".tmp/sector-aviso.png" });

  await nuevaSalud({ status: "ok", version: "2.1.0", mode: "estándar", sectors: ["estetica_salud"] });
  await abrir();
  ok("sobrevive a recargar", (await select.inputValue()) === "estetica_salud");
  await page.getByText("Quién responde a tus clientes").waitFor();
  ok("un cerebro que sí lo anuncia: sin aviso", (await aviso.count()) === 0);

  await page.route("**/api/agent/profile", (r) =>
    r.request().method() === "PUT" ? r.fulfill({ status: 500, json: { error: { message: "x" } } }) : r.continue()
  );
  await select.selectOption("general");
  await page.getByText("No se pudo guardar el sector").waitFor({ timeout: 10_000 });
  ok("si guardar falla, lo dice y regresa al que sigue activo", (await select.inputValue()) === "estetica_salud" && (await delCerebro()) === "estetica_salud");
  await page.unroute("**/api/agent/profile");

  const pt = await browser.newContext({ locale: "pt-BR", viewport: { width: 360, height: 780 }, storageState: await ctx.storageState() });
  await pt.addCookies([{ name: "vocero-locale", value: "pt-BR", url: BASE }]);
  const movil = await pt.newPage();
  await abrir(movil);
  const tarjeta = await movil.locator("#agent-sector").locator("xpath=ancestor::div[contains(@class,'lg:col-span-2')]").innerText();
  ok("en portugués, toda la tarjeta", /Setor da empresa/.test(tarjeta) && /Saúde e estética/.test(tarjeta) && /não diagnostica/.test(tarjeta) && !/Salud|negocio/.test(tarjeta), tarjeta);
  ok("en celular no se desborda", await movil.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  await movil.locator("#agent-sector").scrollIntoViewIfNeeded();
  await movil.screenshot({ path: ".tmp/sector-movil-pt.png" });

  await select.selectOption("general");
  await page.getByText("Sin reglas de sector").waitFor({ timeout: 10_000 });
  await page.getByText("Guardado ✓").waitFor({ timeout: 10_000 });
  ok("volver a General las quita", (await delCerebro()) === "general");
  ok("sin errores en el navegador", errores.length === 0, errores.join(" | "));
} catch (err) {
  ok("la prueba llegó al final", false, String(err?.message ?? err));
} finally {
  await browser.close();
  falso.close();
}
console.log(`\n${total - fallas}/${total} checks en verde`);
process.exit(fallas ? 1 : 0);
