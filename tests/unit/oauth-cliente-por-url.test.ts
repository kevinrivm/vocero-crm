import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DocumentoClienteInvalido,
  esClienteUrl,
  idLocalDeClienteUrl,
  PREFIJO_CLIENTE_URL,
  validarDocumento,
} from "@/server/oauth/cliente-por-url";
import { metadatosServidor } from "@/server/oauth/nucleo";
import { direccionPublica } from "@/server/oauth/red";

const MUSE = "https://platform.muse.ai/oauth/client-metadata.json";

/** El documento que publica Muse de Meta (leído el 2026-11-30). */
const DOC_MUSE = {
  client_id: MUSE,
  client_name: "Muse",
  client_uri: "https://muse.ai/",
  logo_uri: "https://muse.ai/images/pwa_icons/any/512.png",
  redirect_uris: ["https://platform.muse.ai/oauth/credential-test/callback"],
  grant_types: ["authorization_code", "refresh_token"],
  response_types: ["code"],
  token_endpoint_auth_method: "none",
};

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("client_id por URL (Client ID Metadata Document)", () => {
  it("reconoce la URL de Muse y no un id registrado", () => {
    expect(esClienteUrl(MUSE)).toBe(true);
    expect(esClienteUrl("vc_abc123")).toBe(false);
    expect(esClienteUrl(null)).toBe(false);
  });

  it("exige https con ruta, sin credenciales ni fragmento", () => {
    expect(esClienteUrl("https://muse.ai")).toBe(false);
    expect(esClienteUrl("https://muse.ai/")).toBe(false);
    expect(esClienteUrl("https://u:p@muse.ai/c.json")).toBe(false);
    expect(esClienteUrl("https://muse.ai/c.json#x")).toBe(false);
    expect(esClienteUrl("http://muse.ai/c.json")).toBe(false);
    expect(esClienteUrl(`https://muse.ai/${"a".repeat(600)}`)).toBe(false);
  });

  it("http de loopback solo con los mocks encendidos (E2E local)", () => {
    expect(esClienteUrl("http://127.0.0.1:4999/c.json")).toBe(false);
    vi.stubEnv("WA_MOCK_ENABLED", "true");
    vi.stubEnv("NODE_ENV", "test");
    expect(esClienteUrl("http://127.0.0.1:4999/c.json")).toBe(true);
    expect(esClienteUrl("http://10.0.0.5/c.json")).toBe(false);
  });

  it("id local estable, distinto por negocio y con su propio prefijo", () => {
    const a = idLocalDeClienteUrl("org_a", MUSE);
    expect(a).toBe(idLocalDeClienteUrl("org_a", MUSE));
    expect(a).not.toBe(idLocalDeClienteUrl("org_b", MUSE));
    expect(a.startsWith(PREFIJO_CLIENTE_URL)).toBe(true);
    expect(a.length).toBeLessThanOrEqual(64);
  });

  it("acepta el documento real de Muse", () => {
    expect(validarDocumento(MUSE, DOC_MUSE)).toEqual({
      clientId: MUSE,
      nombre: "Muse",
      redirectUris: ["https://platform.muse.ai/oauth/credential-test/callback"],
    });
  });

  it("rechaza un documento que dice ser de otra URL", () => {
    expect(() => validarDocumento("https://malo.example/c.json", DOC_MUSE)).toThrow(DocumentoClienteInvalido);
  });

  it("rechaza clientes con secreto, sin código o con regresos inválidos", () => {
    expect(() => validarDocumento(MUSE, { ...DOC_MUSE, token_endpoint_auth_method: "client_secret_post" })).toThrow(
      DocumentoClienteInvalido
    );
    expect(() => validarDocumento(MUSE, { ...DOC_MUSE, grant_types: ["client_credentials"] })).toThrow(DocumentoClienteInvalido);
    expect(() => validarDocumento(MUSE, { ...DOC_MUSE, redirect_uris: ["javascript:alert(1)"] })).toThrow(DocumentoClienteInvalido);
    expect(() => validarDocumento(MUSE, { ...DOC_MUSE, redirect_uris: [] })).toThrow(DocumentoClienteInvalido);
    expect(() => validarDocumento(MUSE, "no es un objeto")).toThrow(DocumentoClienteInvalido);
  });

  it("sin nombre usa el host del documento", () => {
    const { client_name: _, ...sinNombre } = DOC_MUSE;
    expect(validarDocumento(MUSE, sinNombre).nombre).toBe("platform.muse.ai");
  });

  it("los metadatos del servidor lo anuncian", () => {
    expect(metadatosServidor("https://a.vocerocrm.com").client_id_metadata_document_supported).toBe(true);
  });
});

describe("direccionPublica (guardia de la descarga)", () => {
  it("acepta direcciones de Internet", () => {
    expect(direccionPublica("157.240.22.35")).toBe(true);
    expect(direccionPublica("2a03:2880:f12f:83:face:b00c:0:25de")).toBe(true);
  });
  it("rechaza la red interna, loopback, metadatos de nube e IPv4 escondidas en IPv6", () => {
    for (const ip of ["127.0.0.1", "10.0.0.5", "172.18.0.2", "192.168.1.1", "169.254.169.254", "::1", "::ffff:10.0.0.1", "fd00::1", "nombre"]) {
      expect(direccionPublica(ip)).toBe(false);
    }
  });
});
