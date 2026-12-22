// Permisos del rol `member` fuera de Ajustes.
//
// Recorre todas las rutas de sesión de `src/app/api/` que escriben. Cada una
// está en una de tres listas: exige poder configurar, comprueba el rol por
// dentro, o es trabajo del día a día y la usa todo el equipo. Una ruta nueva
// que no esté en ninguna rompe la suite: alguien tiene que decidir de quién es.
//
// `settings/` tiene su propia prueba (`fork-settings-permisos.test.ts`).
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it, vi } from "vitest";

const sesion = vi.hoisted(() => ({ role: "member" }));
vi.mock("@/lib/auth/session", () => ({
  UnauthorizedError: class extends Error {},
  requireSession: async () => ({ userId: "usr_1", organizationId: "org_a", role: sesion.role }),
}));

const RAIZ = join(process.cwd(), "src/app/api");

/** Con otra puerta (llave, firma, OAuth), con su propia prueba, o de desarrollo. */
const OTRA_PUERTA = ["auth/", "bot/", "dev/", "oauth/", "settings/", "v1/", "webhooks/"];

const SOLO_CONFIGURA = [
  "agent/profile PUT",
  "automations POST",
  "automations/[id] DELETE",
  "automations/[id] PATCH",
  "automations/[id]/enable POST",
  "automations/[id]/pause POST",
  "automations/[id]/preview POST",
  "automations/policy PUT",
  "calendar/settings PUT",
  "contacts/import POST",
  "kb POST",
  "kb/[id] DELETE",
  "kb/[id] PATCH",
  "lab/runs POST",
  "lab/suggestions/apply POST",
  "pipeline/stages POST",
  "pipeline/stages/[id] DELETE",
  "pipeline/stages/[id] PATCH",
  "templates POST",
];

/** Comprueban el rol por dentro: el archivo que lo hace. */
const CHEQUEO_INTERNO: Record<string, string> = {
  "agent/profile/preset POST": "src/server/http/agent-preset.ts",
  "conversations/[id] DELETE": "src/app/api/conversations/[id]/route.ts",
  "conversations/[id]/notes/[noteId] DELETE":
    "src/app/api/conversations/[id]/notes/[noteId]/route.ts",
  "quick-replies POST": "src/server/http/quick-replies.ts",
  "quick-replies/[id] DELETE": "src/server/http/quick-reply.ts",
  "quick-replies/[id] PATCH": "src/server/http/quick-reply.ts",
};

/** Atender: Bandeja, contactos, tratos y citas. */
const TODO_EL_EQUIPO = [
  "bookings POST",
  "bookings/[id] PATCH",
  "contacts POST",
  "contacts/[id] PATCH",
  "contacts/[id]/followup-opt-out PUT",
  "contacts/[id]/start-conversation POST",
  "conversations/[id] PATCH",
  "conversations/[id]/messages POST",
  "conversations/[id]/messages/[messageId]/reaction POST",
  "conversations/[id]/messages/forward POST",
  "conversations/[id]/messages/forward-image POST",
  "conversations/[id]/messages/media POST",
  "conversations/[id]/messages/template POST",
  "conversations/[id]/notes POST",
  "conversations/[id]/pin DELETE",
  "conversations/[id]/pin POST",
  "followups POST",
  "followups/[id]/cancel POST",
  "pipeline/leads/[id] PATCH",
  // Pendiente de decidir: hoy cualquiera la carga si la base está vacía.
  "seed/demo POST",
  // Solo trae de Meta el estado de revisión.
  "templates/sync POST",
];

function rutas(dir: string): string[] {
  return readdirSync(dir).flatMap((nombre) => {
    const p = join(dir, nombre);
    if (statSync(p).isDirectory()) return rutas(p);
    return nombre === "route.ts" ? [p] : [];
  });
}

const escrituras = rutas(RAIZ)
  .map((p) => ({ rel: relative(RAIZ, p).split("\\").join("/").replace(/\/route\.ts$/, ""), p }))
  .filter(({ rel }) => !OTRA_PUERTA.some((x) => `${rel}/`.startsWith(x)))
  .flatMap(({ rel, p }) =>
    [
      ...readFileSync(p, "utf8").matchAll(
        /export (?:const|async function) (POST|PUT|PATCH|DELETE)\b(?:\s*=\s*(?:soloConAutomatizaciones\()?([A-Za-z]+)\()?/g
      ),
    ].map((m) => ({ clave: `${rel} ${m[1]}`, envoltorio: m[2] ?? "(sin envoltorio)" }))
  );

describe("permisos de las rutas que escriben", () => {
  it("cada ruta está decidida, y las listas no nombran rutas que ya no existen", () => {
    const decididas = [...SOLO_CONFIGURA, ...Object.keys(CHEQUEO_INTERNO), ...TODO_EL_EQUIPO];
    expect(escrituras.map((e) => e.clave).sort()).toEqual(decididas.sort());
  });

  it.each(escrituras)("$clave usa la puerta que le toca", ({ clave, envoltorio }) => {
    expect(envoltorio).toBe(SOLO_CONFIGURA.includes(clave) ? "withConfigAuth" : "withAuth");
    const interno = CHEQUEO_INTERNO[clave];
    if (interno) {
      expect(readFileSync(join(process.cwd(), interno), "utf8")).toContain(
        "canConfigure(session.role)"
      );
    }
  });
});

describe("un miembro recibe 403 antes de tocar nada", () => {
  // El cuerpo es inválido a propósito: el 403 va antes que la validación.
  const req = () => new Request("http://localhost/x", { method: "POST", body: "{}" });
  const ctx = { params: Promise.resolve({ id: "x" }) };
  type Ruta = (...args: unknown[]) => Promise<Response>;
  const casos: [string, () => Promise<unknown>][] = [
    ["agent/profile PUT", () => import("@/app/api/agent/profile/route")],
    ["calendar/settings PUT", () => import("@/app/api/calendar/settings/route")],
    ["contacts/import POST", () => import("@/app/api/contacts/import/route")],
    ["kb POST", () => import("@/app/api/kb/route")],
    ["kb/[id] PATCH", () => import("@/app/api/kb/[id]/route")],
    ["kb/[id] DELETE", () => import("@/app/api/kb/[id]/route")],
    ["lab/runs POST", () => import("@/app/api/lab/runs/route")],
    ["lab/suggestions/apply POST", () => import("@/app/api/lab/suggestions/apply/route")],
    ["pipeline/stages POST", () => import("@/app/api/pipeline/stages/route")],
    ["pipeline/stages/[id] PATCH", () => import("@/app/api/pipeline/stages/[id]/route")],
    ["pipeline/stages/[id] DELETE", () => import("@/app/api/pipeline/stages/[id]/route")],
    ["templates POST", () => import("@/app/api/templates/route")],
  ];
  it.each(casos)("%s", async (clave, cargar) => {
    const modulo = (await cargar()) as Record<string, Ruta>;
    const res = await modulo[clave.split(" ")[1]!]!(req(), ctx);
    expect(res.status).toBe(403);
    expect((await res.json()).error.code).toBe("forbidden");
  }, 30_000);
});
