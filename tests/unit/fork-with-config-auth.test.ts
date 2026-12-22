// fork: F1-01 / F1-02 — `withConfigAuth` y su efecto en rutas reales de Ajustes.
import { beforeEach, describe, expect, it, vi } from "vitest";

const sesion = vi.hoisted(() => ({
  actual: { userId: "usr_1", organizationId: "org_a", role: "owner" } as {
    userId: string;
    organizationId: string;
    role: string;
  } | null,
}));

vi.mock("@/lib/auth/session", () => {
  class UnauthorizedError extends Error {}
  return {
    UnauthorizedError,
    requireSession: async () => {
      if (!sesion.actual) throw new UnauthorizedError("sin sesión");
      return sesion.actual;
    },
  };
});

const { withConfigAuth, FORBIDDEN_CONFIG_MESSAGE } = await import("@/lib/api-config");

function comoRol(role: string | null) {
  sesion.actual = role === null ? null : { userId: "usr_1", organizationId: "org_a", role };
}

describe("withConfigAuth", () => {
  const handler = vi.fn(async () => Response.json({ ok: true }));
  const ruta = withConfigAuth(handler);

  beforeEach(() => handler.mockClear());

  it.each(["owner", "admin"])("deja pasar a %s", async (role) => {
    comoRol(role);
    const res = await ruta();
    expect(res.status).toBe(200);
    expect(handler).toHaveBeenCalledOnce();
  });

  it.each(["member", "", "otro-rol"])("responde 403 a '%s' sin ejecutar el handler", async (role) => {
    comoRol(role);
    const res = await ruta();
    expect(res.status).toBe(403);
    const body = (await res.json()) as { error: { code: string; message: string } };
    expect(body.error.code).toBe("forbidden");
    expect(body.error.message).toBe(FORBIDDEN_CONFIG_MESSAGE);
    expect(handler).not.toHaveBeenCalled();
  });

  it("sin sesión responde 401 (lo resuelve withAuth)", async () => {
    comoRol(null);
    const res = await ruta();
    expect(res.status).toBe(401);
    expect(handler).not.toHaveBeenCalled();
  });

  it("pasa la sesión y los argumentos al handler", async () => {
    comoRol("owner");
    const conArgs = vi.fn(async (_s: unknown, req: Request) =>
      Response.json({ metodo: req.method })
    );
    const res = await withConfigAuth(conArgs)(new Request("http://x/", { method: "PUT" }));
    expect(await res.json()).toEqual({ metodo: "PUT" });
    expect(conArgs.mock.calls[0]?.[0]).toMatchObject({ organizationId: "org_a", role: "owner" });
  });
});

describe("rutas de Ajustes con un member", () => {
  const casos: Array<[string, string]> = [
    ["@/app/api/settings/whatsapp/route", "PUT"],
    ["@/app/api/settings/whatsapp/route", "DELETE"],
    ["@/app/api/settings/ai/route", "PUT"],
    ["@/app/api/settings/ai/route", "DELETE"],
    ["@/app/api/settings/capi/route", "PUT"],
    ["@/app/api/settings/channels/route", "POST"],
    ["@/app/api/settings/webhook/route", "GET"],
    ["@/app/api/settings/webhook/route", "POST"],
  ];

  it.each(casos)("%s %s responde 403", async (modulo, metodo) => {
    comoRol("member");
    const mod = (await import(modulo)) as Record<string, (req: Request) => Promise<Response>>;
    const handler = mod[metodo];
    expect(handler, `${modulo} no exporta ${metodo}`).toBeTypeOf("function");
    const res = await handler!(
      new Request("http://localhost/api/x", {
        method: metodo,
        body: metodo === "GET" || metodo === "DELETE" ? undefined : "{}",
        headers: { "content-type": "application/json" },
      })
    );
    expect(res.status).toBe(403);
  });
});
