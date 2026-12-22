// Nombrar y quitar administradores es del propietario, y solo por
// `/api/settings/team/[id]`. El camino completo contra la app y la base vive en
// `scripts/e2e-permisos-miembro.mjs`.
import { beforeAll, describe, expect, it, vi } from "vitest";

const sesion = vi.hoisted(() => ({ role: "member" }));
vi.mock("@/lib/auth/session", () => ({
  UnauthorizedError: class extends Error {},
  requireSession: async () => ({ userId: "usr_1", organizationId: "org_a", role: sesion.role }),
}));
const base = vi.hoisted(() => ({ consultas: 0 }));
vi.mock("@/lib/db", async (original) => ({
  ...(await original<typeof import("@/lib/db")>()),
  // Ningún caso de este archivo debe llegar a la base.
  getDb: () =>
    new Proxy({}, {
      get: (_t, clave) => {
        if (["select", "update", "insert", "delete", "transaction", "query"].includes(String(clave))) base.consultas++;
        return undefined;
      },
    }),
}));

describe("PATCH /api/settings/team/[id]", () => {
  const cambiar = async (role: string, body: unknown) => {
    sesion.role = role;
    base.consultas = 0;
    const { PATCH } = await import("@/app/api/settings/team/[id]/route");
    const res = await PATCH(
      new Request("http://localhost/x", { method: "PATCH", body: JSON.stringify(body) }),
      { params: Promise.resolve({ id: "mem_x" }) }
    );
    return { status: res.status, code: (await res.json()).error?.code, consultas: base.consultas };
  };

  it.each(["admin", "member"])("un %s recibe 403 sin tocar la base", async (role) => {
    expect(await cambiar(role, { role: "admin" })).toEqual({ status: 403, code: "forbidden", consultas: 0 });
  }, 30_000);

  it.each([{ role: "owner" }, { role: "admin,owner" }, { role: "" }, {}])(
    "ni el propietario puede dar otro rol: %j",
    async (body) => {
      expect(await cambiar("owner", body)).toEqual({ status: 422, code: "invalid_body", consultas: 0 });
    }
  );
});

describe("las rutas de organización de Better Auth están cerradas", () => {
  beforeAll(() => {
    vi.stubEnv("APP_BASE_URL", "http://localhost:3000");
    vi.stubEnv("DATABASE_URL", "postgres://x:x@localhost:1/x");
    vi.stubEnv("BETTER_AUTH_SECRET", "s".repeat(32));
    vi.stubEnv("ENCRYPTION_KEY", Buffer.alloc(32, 1).toString("base64"));
    vi.stubEnv("META_WEBHOOK_VERIFY_TOKEN", "v".repeat(32));
  });

  it("todas las que publica el plugin responden 404", async () => {
    const { getAuth } = await import("@/lib/auth");
    const auth = getAuth();
    const rutas = Object.values(auth.api as Record<string, { path?: string; options?: { method?: string | string[] } }>)
      .filter((e) => e.path?.startsWith("/organization/"))
      .map((e) => ({ path: e.path!, method: [e.options?.method ?? "GET"].flat()[0]! }));
    // Si el plugin cambia de prefijo, esto lo avisa en vez de pasar en vacío.
    expect(rutas.map((r) => r.path)).toEqual(
      expect.arrayContaining(["/organization/update-member-role", "/organization/remove-member", "/organization/invite-member", "/organization/create"])
    );
    for (const { path, method } of rutas) {
      const res = await auth.handler(
        new Request(`http://localhost:3000/api/auth${path}`, {
          method,
          headers: { origin: "http://localhost:3000", "content-type": "application/json" },
          body: method === "GET" ? undefined : "{}",
        })
      );
      expect(res.status, `${method} ${path}`).toBe(404);
    }
  }, 30_000);
});
