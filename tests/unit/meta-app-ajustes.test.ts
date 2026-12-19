import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * 081 — La app de Meta de «Conectar con Meta» se configura en Ajustes.
 *
 *   - precedencia: la fila manda; sin fila, el entorno; sin nada, ninguna;
 *   - guardar: Meta verifica App ID + secreto (rechazo → nada se guarda;
 *     sin respuesta → se guarda sin verificar); el secreto va cifrado y solo
 *     sale su final; el secreto se puede omitir solo con el mismo App ID;
 *   - la ruta PUT/DELETE: rol, origen, cuerpo, y nunca el secreto.
 */

const env = vi.hoisted(() => ({
  APP_BASE_URL: "https://crm.ejemplo.test",
  ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
  META_GRAPH_BASE_URL: "http://127.0.0.1:1",
  META_GRAPH_API_VERSION: "v25.0",
  META_APP_ID: undefined as string | undefined,
  META_EMBEDDED_CONFIG_ID: undefined as string | undefined,
  META_APP_SECRET: undefined as string | undefined,
}));
vi.mock("@/lib/env", () => ({ getEnv: () => env }));

/** Una «tabla» de una fila por organización, suficiente para el módulo. */
const db = vi.hoisted(() => ({ filas: new Map<string, Record<string, unknown>>(), org: "org_1" }));
vi.mock("@/lib/db", async (original) => {
  const real = await original<typeof import("@/lib/db")>();
  return {
    ...real,
    getDb: () => ({
      select: () => ({
        from: () => ({ where: () => ({ limit: async () => (db.filas.has(db.org) ? [db.filas.get(db.org)] : []) }) }),
      }),
      insert: () => ({
        values: (v: Record<string, unknown>) => ({
          onConflictDoUpdate: ({ set }: { set: Record<string, unknown> }) => ({
            returning: async () => {
              const prev = db.filas.get(v.organizationId as string);
              const fila = prev ? { ...prev, ...set } : { ...v };
              db.filas.set(v.organizationId as string, fila);
              return [fila];
            },
          }),
        }),
      }),
      delete: () => ({ where: async () => void db.filas.delete(db.org) }),
    }),
  };
});

const mocks = vi.hoisted(() => ({ session: vi.fn() }));
vi.mock("@/lib/auth/session", async (original) => ({
  ...(await original<typeof import("@/lib/auth/session")>()),
  requireSession: mocks.session,
}));

import {
  guardarAppEmbebida,
  resolverAppEmbebida,
  verificarApp,
} from "@/server/whatsapp/meta-app";
import { DELETE, PUT } from "@/app/api/settings/whatsapp/embedded/app/route";
import { resetRateLimit } from "@/lib/rate-limit";

/** «Meta»: token de app con el secreto correcto; App ID 5… = caído. */
let server: Server;
const pedidas: URLSearchParams[] = [];
beforeAll(async () => {
  server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    if (url.pathname === "/v25.0/oauth/access_token") {
      pedidas.push(url.searchParams);
      const id = url.searchParams.get("client_id") ?? "";
      if (id.startsWith("5")) {
        res.writeHead(503).end("{}");
        return;
      }
      const ok = url.searchParams.get("client_secret") === "secreto-bueno-1234";
      res.writeHead(ok ? 200 : 400, { "content-type": "application/json" });
      res.end(JSON.stringify(ok ? { access_token: `app-token-${id}` } : { error: { code: 101 } }));
      return;
    }
    res.writeHead(404).end("{}");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  env.META_GRAPH_BASE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

/** El nombre de la app va por `graphRequest` (fetch). */
const fetchMock = vi.fn();

beforeEach(() => {
  db.filas.clear();
  db.org = "org_1";
  pedidas.length = 0;
  env.META_APP_ID = undefined;
  env.META_EMBEDDED_CONFIG_ID = undefined;
  env.META_APP_SECRET = undefined;
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  fetchMock.mockResolvedValue(new Response(JSON.stringify({ id: "1", name: "Mi App" }), { status: 200 }));
  mocks.session.mockResolvedValue({ organizationId: "org_1", userId: "usr_1", role: "owner" });
  resetRateLimit();
});
afterEach(() => vi.unstubAllGlobals());

describe("verificarApp", () => {
  it("ok con el nombre; rechazada con 4xx; sin respuesta con 5xx", async () => {
    expect(await verificarApp("111", "secreto-bueno-1234")).toEqual({ estado: "ok", appName: "Mi App" });
    expect(pedidas[0]!.get("grant_type")).toBe("client_credentials");
    expect(await verificarApp("111", "otro")).toEqual({ estado: "rechazada" });
    expect(await verificarApp("555", "secreto-bueno-1234")).toEqual({ estado: "sin_respuesta" });
  });

  it("si el nombre no se puede leer, la app igual queda verificada", async () => {
    fetchMock.mockRejectedValueOnce(new Error("red"));
    expect(await verificarApp("111", "secreto-bueno-1234")).toEqual({ estado: "ok", appName: null });
  });
});

describe("guardar y resolver", () => {
  it("sin nada no hay app; con entorno, la del entorno; con fila, la fila manda (CA-5)", async () => {
    expect((await resolverAppEmbebida("org_1")).app).toBeNull();

    env.META_APP_ID = "999";
    env.META_EMBEDDED_CONFIG_ID = "888";
    env.META_APP_SECRET = "del-entorno";
    expect((await resolverAppEmbebida("org_1")).app).toMatchObject({ source: "env", appId: "999", secret: "del-entorno" });

    await guardarAppEmbebida({ organizationId: "org_1", appId: "111", configId: "222", secret: "secreto-bueno-1234" });
    const r = await resolverAppEmbebida("org_1");
    expect(r.app).toMatchObject({ source: "org", appId: "111", configId: "222", secret: "secreto-bueno-1234" });
    expect(r.publica).toMatchObject({ source: "org", appName: "Mi App", secretLast4: "1234" });
    expect(JSON.stringify(r.publica)).not.toContain("secreto-bueno");
  });

  it("el secreto se guarda cifrado (CA-6)", async () => {
    await guardarAppEmbebida({ organizationId: "org_1", appId: "111", configId: "222", secret: "secreto-bueno-1234" });
    const fila = db.filas.get("org_1")!;
    expect(JSON.stringify(fila)).not.toContain("secreto-bueno");
    expect(fila.secretLast4).toBe("1234");
    expect(fila.verifiedAt).toBeInstanceOf(Date);
  });

  it("Meta rechaza → no se guarda nada (CA-3)", async () => {
    await expect(
      guardarAppEmbebida({ organizationId: "org_1", appId: "111", configId: "222", secret: "malo" })
    ).rejects.toMatchObject({ code: "meta_rechazo" });
    expect(db.filas.size).toBe(0);
  });

  it("Meta no responde → se guarda sin verificar (CA-4)", async () => {
    const r = await guardarAppEmbebida({ organizationId: "org_1", appId: "555", configId: "222", secret: "lo-que-sea" });
    expect(r.verified).toBe(false);
    expect(db.filas.get("org_1")!.verifiedAt).toBeNull();
    expect((await resolverAppEmbebida("org_1")).app?.appId).toBe("555");
  });

  it("cambiar solo el Configuration ID conserva el secreto; otro App ID lo exige (CA-9)", async () => {
    await guardarAppEmbebida({ organizationId: "org_1", appId: "111", configId: "222", secret: "secreto-bueno-1234" });
    await guardarAppEmbebida({ organizationId: "org_1", appId: "111", configId: "333", secret: null });
    expect((await resolverAppEmbebida("org_1")).app).toMatchObject({ configId: "333", secret: "secreto-bueno-1234" });
    await expect(
      guardarAppEmbebida({ organizationId: "org_1", appId: "777", configId: "333", secret: null })
    ).rejects.toMatchObject({ code: "falta_secreto" });
  });
});

describe("la ruta /api/settings/whatsapp/embedded/app", () => {
  const put = (body: unknown, origin = "https://crm.ejemplo.test") =>
    PUT(
      new Request("https://crm.ejemplo.test/api/settings/whatsapp/embedded/app", {
        method: "PUT",
        headers: { "content-type": "application/json", origin, host: "crm.ejemplo.test" },
        body: JSON.stringify(body),
      })
    );
  const del = (origin = "https://crm.ejemplo.test") =>
    DELETE(
      new Request("https://crm.ejemplo.test/api/settings/whatsapp/embedded/app", {
        method: "DELETE",
        headers: { origin, host: "crm.ejemplo.test" },
      })
    );
  const valido = { appId: "111", configId: "222", appSecret: "secreto-bueno-1234" };

  it("guarda y responde la app pública, sin el secreto", async () => {
    const res = await put(valido);
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data).toMatchObject({ verified: true, app: { source: "org", appId: "111", secretLast4: "1234" } });
    expect(JSON.stringify(data)).not.toContain("secreto-bueno");
  });

  it("rechazo de Meta → 422 meta_rechazo sin el secreto en el mensaje", async () => {
    const res = await put({ ...valido, appSecret: "malo-malisimo" });
    expect(res.status).toBe(422);
    const data = await res.json();
    expect(data.error.code).toBe("meta_rechazo");
    expect(JSON.stringify(data)).not.toContain("malo-malisimo");
  });

  it("IDs no numéricos → 422 de validación, sin preguntar a Meta", async () => {
    expect((await put({ ...valido, appId: "abc" })).status).toBe(422);
    expect(pedidas).toHaveLength(0);
  });

  it("un miembro u otro origen no pueden (CA-8)", async () => {
    mocks.session.mockResolvedValue({ organizationId: "org_1", userId: "usr_2", role: "member" });
    expect((await put(valido)).status).toBe(403);
    expect((await del()).status).toBe(403);
    mocks.session.mockResolvedValue({ organizationId: "org_1", userId: "usr_1", role: "owner" });
    expect((await put(valido, "https://evil.test")).status).toBe(403);
    expect(db.filas.size).toBe(0);
  });

  it("DELETE quita la fila y vuelve el entorno", async () => {
    await put(valido);
    env.META_APP_ID = "999";
    env.META_EMBEDDED_CONFIG_ID = "888";
    env.META_APP_SECRET = "del-entorno";
    const res = await del();
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ app: { source: "env", appId: "999", secretLast4: null } });
  });
});
