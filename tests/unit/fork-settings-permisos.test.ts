// fork: F1-04 — regresión global de permisos en Ajustes.
//
// Recorre TODAS las rutas de `src/app/api/settings/` y falla si un handler que
// escribe (POST, PUT, PATCH, DELETE) queda solo con `withAuth`, es decir,
// abierto a cualquier miembro del equipo. Una ruta nueva sin permiso rompe la
// suite antes de llegar a producción.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const RAIZ = join(process.cwd(), "src/app/api/settings");

/** Envoltorios que ya exigen poder configurar. */
const ENVOLTORIOS_SEGUROS = ["withConfigAuth", "withApiSettingsAuth", "withAvisosAuth"];

/**
 * Handlers que siguen con `withAuth` porque comprueban el rol por dentro.
 * Cada entrada dice qué texto debe aparecer en el archivo como prueba.
 */
const CON_CHEQUEO_INTERNO: Record<string, string> = {
  "appearance/route.ts POST|PUT": "canConfigure(session.role)",
  "whatsapp/embedded/route.ts POST": "canConfigure(session.role)",
  "whatsapp/embedded/app/route.ts PUT|DELETE": "canConfigure(session.role)",
  "webhook/eventos/route.ts POST": "canConfigure(session.role)",
  "team/route.ts POST": 'session.role !== "owner"',
  "team/[id]/route.ts PATCH": 'session.role !== "owner"',
};

/** GET que exponen secretos o teléfonos del equipo y por eso también exigen configurar. */
const LECTURAS_PROTEGIDAS = ["webhook/route.ts", "team-alerts/route.ts"];

function rutas(dir: string): string[] {
  return readdirSync(dir).flatMap((nombre) => {
    const p = join(dir, nombre);
    if (statSync(p).isDirectory()) return rutas(p);
    return nombre === "route.ts" ? [p] : [];
  });
}

type Handler = { metodo: string; envoltorio: string };

function handlers(codigo: string): Handler[] {
  const re = /export const (GET|POST|PUT|PATCH|DELETE)\s*=\s*([A-Za-z]+)\(/g;
  return [...codigo.matchAll(re)].map((m) => ({ metodo: m[1]!, envoltorio: m[2]! }));
}

function excepcion(rel: string, metodo: string): string | undefined {
  for (const [clave, prueba] of Object.entries(CON_CHEQUEO_INTERNO)) {
    const [archivo, metodos] = clave.split(" ");
    if (archivo === rel && metodos!.split("|").includes(metodo)) return prueba;
  }
  return undefined;
}

const archivos = rutas(RAIZ).map((p) => ({
  rel: relative(RAIZ, p).split("\\").join("/"),
  codigo: readFileSync(p, "utf8"),
}));

describe("permisos de Ajustes", () => {
  it("encuentra las rutas de Ajustes", () => {
    expect(archivos.length).toBeGreaterThan(20);
  });

  for (const { rel, codigo } of archivos) {
    for (const { metodo, envoltorio } of handlers(codigo)) {
      if (metodo === "GET" && !LECTURAS_PROTEGIDAS.includes(rel)) continue;

      it(`${rel} ${metodo} exige poder configurar`, () => {
        if (ENVOLTORIOS_SEGUROS.includes(envoltorio)) return;
        const prueba = excepcion(rel, metodo);
        expect(
          prueba,
          `${rel} ${metodo} usa ${envoltorio} sin chequeo de rol: usa withConfigAuth o agrégalo a CON_CHEQUEO_INTERNO con su prueba`
        ).toBeDefined();
        expect(codigo).toContain(prueba);
      });
    }
  }
});
