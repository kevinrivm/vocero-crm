import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const guardar = vi.hoisted(() => vi.fn(async () => {}));
const resolverZernio = vi.hoisted(() => vi.fn());
const consultarMeta = vi.fn<typeof fetch>();

vi.mock("@/lib/auth/session", () => ({
  UnauthorizedError: class UnauthorizedError extends Error {},
  requireSession: async () => ({ userId: "usr_1", organizationId: "org_a", role: "owner" }),
}));
vi.mock("@/lib/env", () => ({ getEnv: () => ({ CHANNELS: "whatsapp,instagram" }) }));
vi.mock("@/server/instagram/credentials", () => ({
  getInstagramCredentialsByOrg: async () => null,
  saveInstagramCredentials: guardar,
}));
vi.mock("@/server/zernio/guardar", () => ({ resolveZernioAccount: resolverZernio }));
vi.mock("@/server/zernio/conexiones", () => ({ ensureWebhookForOrg: async () => ({ ok: true }) }));
vi.mock("@/server/zernio/cuentas", () => ({ zernioAccountName: () => "Negocio", accountHealth: () => "active" }));

import { PUT } from "@/app/api/settings/instagram/route";

const profesional = "17841400000000001";
const redondeado = "17841400000000000";
const idDeApp = "28978600000000000";
const token = "token-sintetico";

function probar(cuerpo: Record<string, unknown> = {}) {
  return PUT(new Request("https://crm.example.test/api/settings/instagram", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ source: "meta", igUserId: profesional, token, ...cuerpo }),
  }));
}

beforeEach(() => {
  vi.stubEnv("IG_GRAPH_BASE_URL", "https://graph.example.test");
  vi.stubEnv("META_GRAPH_API_VERSION", "v25.0");
  vi.stubGlobal("fetch", consultarMeta);
  consultarMeta.mockReset();
  guardar.mockClear();
  resolverZernio.mockReset();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("conexión directa de Instagram", () => {
  it.each([
    { id: idDeApp, user_id: profesional, username: "cuenta.prueba" },
    { data: [{ id: idDeApp, user_id: profesional, username: "cuenta.prueba" }] },
  ])("valida user_id y guarda el mismo ID que usan los webhooks", async (perfil) => {
    consultarMeta.mockResolvedValueOnce(Response.json(perfil));
    const respuesta = await probar();
    expect(respuesta.status).toBe(200);
    expect(await respuesta.json()).toEqual({ ok: true, username: "cuenta.prueba" });
    expect(consultarMeta).toHaveBeenCalledWith("https://graph.example.test/v25.0/me?fields=user_id,username", expect.objectContaining({
      headers: { Authorization: `Bearer ${token}` }, signal: expect.any(AbortSignal), redirect: "error",
    }));
    expect(guardar).toHaveBeenCalledTimes(1);
    expect(guardar).toHaveBeenCalledWith(expect.objectContaining({ organizationId: "org_a", source: "meta", igUserId: profesional, username: "cuenta.prueba" }));
  });

  it("rechaza el ID de la app aunque corresponda al mismo token", async () => {
    consultarMeta.mockResolvedValueOnce(Response.json({ user_id: profesional, id: idDeApp }));
    const respuesta = await probar({ igUserId: idDeApp });
    expect(respuesta.status).toBe(422);
    expect(await respuesta.json()).toMatchObject({ error: { code: "id_mismatch" } });
    expect(guardar).not.toHaveBeenCalled();
  });

  it("nunca compara un ID numérico grande con su valor redondeado", async () => {
    expect(Number(profesional)).toBe(Number(redondeado));
    const cuerpo = `{"id":"${idDeApp}","user_id":${profesional}}`;
    const hayLiteral = JSON.parse(profesional, (_clave, _valor, contexto?: { source?: string }) => contexto?.source) === profesional;
    consultarMeta.mockResolvedValueOnce(new Response(cuerpo)).mockResolvedValueOnce(new Response(cuerpo));
    expect((await probar({ igUserId: redondeado })).status).toBe(hayLiteral ? 422 : 502);
    expect(guardar).not.toHaveBeenCalled();
    expect((await probar()).status).toBe(hayLiteral ? 200 : 502);
    expect(guardar).toHaveBeenCalledTimes(hayLiteral ? 1 : 0);
  });

  it.each([
    "sin JSON",
    JSON.stringify({ id: idDeApp }),
    JSON.stringify({ user_id: "" }),
    '{"user_id":1.5}',
    JSON.stringify({ data: [{ user_id: profesional }, { user_id: idDeApp }] }),
    JSON.stringify({ user_id: profesional, data: [{ user_id: idDeApp }] }),
  ])("impide guardar una respuesta incompleta o ambigua (%s)", async (cuerpo) => {
    consultarMeta.mockResolvedValueOnce(new Response(cuerpo));
    const respuesta = await probar();
    expect(respuesta.status).toBe(502);
    expect(await respuesta.json()).toMatchObject({ error: { code: "platform_response_invalid" } });
    expect(guardar).not.toHaveBeenCalled();
  });

  it("rechaza un ID manual no numérico sin consultar Graph", async () => {
    expect((await probar({ igUserId: "@cuenta.prueba" })).status).toBe(422);
    expect(consultarMeta).not.toHaveBeenCalled();
    expect(guardar).not.toHaveBeenCalled();
  });

  it("conserva el código de token inválido y el de indisponibilidad", async () => {
    consultarMeta.mockResolvedValueOnce(new Response(null, { status: 401 })).mockRejectedValueOnce(new Error("sin red"));
    const rechazado = await probar();
    expect(rechazado.status).toBe(422);
    expect(await rechazado.json()).toMatchObject({ error: { code: "invalid_token" } });
    const sinRed = await probar();
    expect(sinRed.status).toBe(503);
    expect(await sinRed.json()).toMatchObject({ error: { code: "platform_unavailable" } });
    expect(guardar).not.toHaveBeenCalled();
  });

  it("deja a Zernio resolver su cuenta sin pasar por el verificador de Meta", async () => {
    resolverZernio.mockResolvedValueOnce({ ok: true, account: { _id: "ref-zernio", username: "@cuenta.prueba", platformUserId: "identidad-zernio" } });
    expect((await probar({ source: "zernio", igUserId: null })).status).toBe(200);
    expect(consultarMeta).not.toHaveBeenCalled();
    expect(guardar).toHaveBeenCalledTimes(1);
    expect(guardar).toHaveBeenCalledWith(expect.objectContaining({ source: "zernio", igUserId: "identidad-zernio", accountRef: "ref-zernio" }));
  });
});
