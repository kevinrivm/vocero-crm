import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const dobles = vi.hoisted(() => ({
  getDb: vi.fn(),
  credenciales: vi.fn(),
  partes: vi.fn(),
  perfil: vi.fn(),
}));

vi.mock("@/lib/db", async () => ({ schema: await import("@/lib/db/schema"), getDb: dobles.getDb }));
vi.mock("@/lib/meta/client", async (original) => ({
  ...await original<typeof import("@/lib/meta/client")>(), nombrePerfilInstagram: dobles.perfil,
}));
vi.mock("@/server/instagram/credentials", () => ({
  getInstagramCredentialsByIgUserId: dobles.credenciales,
  getInstagramCredentialsByAccountRef: vi.fn(),
}));
vi.mock("@/server/inbox/partes", () => ({ ingerirPartes: dobles.partes }));

import { getOrCreateContactByIdentity } from "@/server/inbox/identity";
import { procesarFuente } from "@/server/webhooks/procesar";

const provisional = "Contacto de Instagram";
const orgId = "org_prueba";
const cuenta = "17840000000000100";
const contacto = { id: "ct_prueba", name: provisional, nameSource: "perfil", archivedAt: null };
const identidad = {
  identity: "ig:17840000000000200", channel: "instagram", phone: null, waUserId: null, profileName: null,
} as const;

function simularDb(filas: object[][], alActualizar: object[] = [], alInsertar: object[] = []) {
  const where = vi.fn((_condicion: SQL) => ({ returning: async () => alActualizar }));
  const update = vi.fn(() => ({ set: vi.fn(() => ({ where })) }));
  const insertValues = vi.fn((_valor: object) => ({
    onConflictDoNothing: () => ({ returning: async () => alInsertar }),
  }));
  const db = {
    select: () => ({ from: () => ({ where: () => ({ limit: async () => filas.shift() ?? [] }) }) }),
    insert: () => ({ values: insertValues }),
    update,
  };
  dobles.getDb.mockReturnValue(db);
  return { where, update, insertValues };
}

beforeEach(() => {
  vi.clearAllMocks();
  dobles.credenciales.mockResolvedValue({ source: "meta", status: "connected", organizationId: orgId, token: "sintético" });
  dobles.perfil.mockResolvedValue(null);
  dobles.partes.mockImplementation(async (base: { identity: typeof identidad & { cargarPerfilInstagram?: () => Promise<string | null> } }) => {
    await base.identity.cargarPerfilInstagram?.();
  });
});

afterEach(() => vi.unstubAllEnvs());

describe("persistencia de nombres de contacto de Instagram", () => {
  it("usa el nombre consultado al crear una identidad nueva", async () => {
    const cargarPerfilInstagram = vi.fn(async () => "Perfil de prueba");
    const { insertValues } = simularDb([[]], [], [{ ...contacto, name: "Perfil de prueba" }]);
    const result = await getOrCreateContactByIdentity(orgId, { ...identidad, cargarPerfilInstagram });
    expect(result.isNew).toBe(true);
    expect(cargarPerfilInstagram).toHaveBeenCalledTimes(1);
    expect(insertValues).toHaveBeenCalledWith(expect.objectContaining({ name: "Perfil de prueba", organizationId: orgId }));
  });

  it("actualiza únicamente el nombre provisional de perfil dentro de la organización", async () => {
    const cargarPerfilInstagram = vi.fn(async () => "Perfil de prueba");
    const { where } = simularDb([[contacto]], [{ ...contacto, name: "Perfil de prueba" }]);
    const result = await getOrCreateContactByIdentity(orgId, { ...identidad, cargarPerfilInstagram });
    expect(result.contact.name).toBe("Perfil de prueba");
    const { sql, params } = new PgDialect().sqlToQuery(where.mock.calls[0]![0]);
    expect(sql).toContain('"organization_id"');
    expect(sql).toContain('"name_source"');
    expect(sql).toContain('"name"');
    expect(params).toEqual([orgId, contacto.id, "perfil", provisional]);
  });

  it.each([
    { ...contacto, name: "Perfil ya conocido" },
    { ...contacto, nameSource: "manual" },
  ])("mantiene un nombre existente o renombrado manualmente ($name, $nameSource)", async (existente) => {
    const cargarPerfilInstagram = vi.fn(async () => "No se debe consultar");
    const { update } = simularDb([[existente]]);
    const result = await getOrCreateContactByIdentity(orgId, { ...identidad, cargarPerfilInstagram });
    expect(result.contact).toBe(existente);
    expect(cargarPerfilInstagram).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });

  it("conserva el respaldo cuando Meta no devuelve nombre", async () => {
    const { update } = simularDb([[contacto]]);
    const result = await getOrCreateContactByIdentity(orgId, { ...identidad, cargarPerfilInstagram: async () => null });
    expect(result.contact.name).toBe(provisional);
    expect(update).not.toHaveBeenCalled();
  });
});

function mensaje(igsid: string, mid: string, extra: { is_echo?: boolean; recipient?: string } = {}) {
  return { sender: { id: igsid }, recipient: { id: extra.recipient ?? cuenta }, message: { mid, text: "Hola", is_echo: extra.is_echo } };
}

const evento = (...messaging: ReturnType<typeof mensaje>[]) => ({ object: "instagram", entry: [{ id: cuenta, messaging }] });

describe("alcance de la consulta de perfil", () => {
  it("mantiene el DM histórico con respaldo aunque la firma de Meta se configure después", async () => {
    vi.stubEnv("META_APP_SECRET", "secreto-cuenta-prueba");
    const payload = { ...evento(mensaje("17841000000000300", "m1")), firmaVerificada: true };
    await procesarFuente("meta_instagram", payload);
    expect(dobles.partes).toHaveBeenCalledTimes(1);
    expect(dobles.perfil).not.toHaveBeenCalled();
  });

  it("excluye ecos, otros destinatarios y remitentes inválidos de la consulta", async () => {
    await procesarFuente("meta_instagram_firmado", evento(
      mensaje("17841000000000300", "m1", { is_echo: true }),
      mensaje("17841000000000301", "m2", { recipient: "17841000000999999" }),
      mensaje("me", "m3")
    ));
    expect(dobles.partes).toHaveBeenCalledTimes(2);
    expect(dobles.perfil).not.toHaveBeenCalled();
  });

  it("limita a cuatro intentos por entrega y deja pasar todos sus mensajes", async () => {
    vi.stubEnv("META_APP_SECRET", "");
    await procesarFuente("meta_instagram_firmado", evento(...Array.from({ length: 6 }, (_, i) => mensaje(`1784100000000040${i}`, `m${i}`))));
    expect(dobles.partes).toHaveBeenCalledTimes(6);
    expect(dobles.perfil).toHaveBeenCalledTimes(4);
  });

  it("evita consultas seguidas del mismo contacto sin detener nuevos DMs", async () => {
    const igsid = "17841000000000500";
    await procesarFuente("meta_instagram_firmado", evento(mensaje(igsid, "m1"), mensaje(igsid, "m2")));
    await procesarFuente("meta_instagram_firmado", evento(mensaje(igsid, "m3")));
    expect(dobles.partes).toHaveBeenCalledTimes(3);
    expect(dobles.perfil).toHaveBeenCalledTimes(1);
    expect(dobles.perfil).toHaveBeenCalledWith(igsid, "sintético");
  });
});
