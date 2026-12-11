import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nombrePerfilInstagram } from "@/lib/meta/client";

const igsid = "17841400000123456";

beforeEach(() => {
  vi.stubEnv("IG_GRAPH_BASE_URL", "https://graph.instagram.com");
  vi.stubEnv("META_GRAPH_API_VERSION", "v25.0");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("perfil de Instagram con login directo", () => {
  it("pide solo nombre y usuario, con el IGSID intacto y el token en el header", async () => {
    const enviar = vi.fn().mockResolvedValue(Response.json({
      name: "  Lucía de Prueba  ", username: "lucia.prueba", follower_count: 7,
    }));
    vi.stubGlobal("fetch", enviar);
    await expect(nombrePerfilInstagram(igsid, "token-sintetico")).resolves.toBe("Lucía de Prueba");
    const [url, opciones] = enviar.mock.calls[0]! as [URL, RequestInit];
    expect(url.origin).toBe("https://graph.instagram.com");
    expect(url.pathname).toBe(`/v25.0/${igsid}`);
    expect([...url.searchParams]).toEqual([["fields", "name,username"]]);
    expect(opciones.headers).toEqual({ Authorization: "Bearer token-sintetico" });
    expect(opciones.redirect).toBe("error");
  });

  it("usa @usuario cuando el nombre falta o trae caracteres de control", async () => {
    const enviar = vi.fn().mockResolvedValue(Response.json({ name: "Nombre\u202E", username: "test.perfil" }));
    vi.stubGlobal("fetch", enviar);
    await expect(nombrePerfilInstagram(igsid, "token-sintetico")).resolves.toBe("@test.perfil");
  });

  it("rechaza un identificador inválido antes de llamar a Meta", async () => {
    const enviar = vi.fn();
    vi.stubGlobal("fetch", enviar);
    await expect(nombrePerfilInstagram("me", "token-sintetico")).resolves.toBeNull();
    expect(enviar).not.toHaveBeenCalled();
  });

  it.each([403, 429, 503])("conserva el respaldo si Meta devuelve %s", async (status) => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ error: "detalle privado" }, { status })));
    await expect(nombrePerfilInstagram(igsid, "token-sintetico")).resolves.toBeNull();
  });

  it("limita el cuerpo aun si falta Content-Length", async () => {
    const flujo = new ReadableStream({ start: (control) => {
      control.enqueue(new Uint8Array(4097));
      control.close();
    } });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(flujo)));
    await expect(nombrePerfilInstagram(igsid, "token-sintetico")).resolves.toBeNull();
  });

  it("impone un plazo al proveedor y degrada sin propagar el error", async () => {
    const enviar = vi.fn((_url: URL, { signal }: RequestInit) => new Promise<Response>((_resolve, reject) => {
      signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
    }));
    vi.stubGlobal("fetch", enviar);
    await expect(nombrePerfilInstagram(igsid, "token-sintetico")).resolves.toBeNull();
    expect(enviar.mock.calls[0]?.[1].signal?.aborted).toBe(true);
  });
});
