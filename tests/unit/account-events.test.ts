import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * 082 — `account_update` con `PARTNER_REMOVED` / `ACCOUNT_OFFBOARDED` marca
 * «hay que reconectar» solo la conexión a la que se refiere el aviso.
 */

const mocks = vi.hoisted(() => ({
  conexiones: vi.fn(),
  marcar: vi.fn(),
}));
vi.mock("@/server/whatsapp/credentials", () => ({
  conexionesDeWaba: mocks.conexiones,
  markReconnectRequired: mocks.marcar,
}));

import { mismoNumero, processAccountUpdateValue } from "@/server/whatsapp/account-events";

const conexion = (organizationId: string, displayPhoneNumber: string, coexistence: boolean) => ({
  organizationId,
  displayPhoneNumber,
  coexistence,
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "info").mockImplementation(() => undefined);
  mocks.marcar.mockResolvedValue(undefined);
  mocks.conexiones.mockResolvedValue([
    conexion("org_a", "+52 1 462 374 9518", true),
    conexion("org_b", "+52 55 1234 5678", false),
  ]);
});

describe("mismoNumero", () => {
  it("compara dígitos y tolera el 1 de México tras la lada", () => {
    expect(mismoNumero("5214623749518", "+52 1 462 374 9518")).toBe(true);
    expect(mismoNumero("524623749518", "+52 1 462 374 9518")).toBe(true);
    expect(mismoNumero("525512345678", "+52 1 462 374 9518")).toBe(false);
    expect(mismoNumero("", "+52 1 462 374 9518")).toBe(false);
    expect(mismoNumero("12345", null)).toBe(false);
  });
});

describe("processAccountUpdateValue", () => {
  it("PARTNER_REMOVED con número marca solo esa conexión", async () => {
    const r = await processAccountUpdateValue("waba1", {
      event: "PARTNER_REMOVED",
      phone_number: "524623749518",
      disconnection_info: { reason: "USER_INITIATED" },
    });
    expect(r).toEqual(["org_a"]);
    expect(mocks.conexiones).toHaveBeenCalledWith("waba1");
    expect(mocks.marcar).toHaveBeenCalledTimes(1);
    expect(mocks.marcar).toHaveBeenCalledWith("org_a");
  });

  it("PARTNER_REMOVED sin número marca todas las de la cuenta", async () => {
    expect(await processAccountUpdateValue("waba1", { event: "PARTNER_REMOVED" })).toEqual(["org_a", "org_b"]);
  });

  it("ACCOUNT_OFFBOARDED sin número solo toca la conexión en coexistencia", async () => {
    expect(await processAccountUpdateValue("waba1", { event: "ACCOUNT_OFFBOARDED" })).toEqual(["org_a"]);
  });

  it("otro evento, otro número o sin cuenta no cambia nada", async () => {
    expect(await processAccountUpdateValue("waba1", { event: "VERIFIED_ACCOUNT" })).toEqual([]);
    expect(await processAccountUpdateValue(null, { event: "PARTNER_REMOVED" })).toEqual([]);
    expect(
      await processAccountUpdateValue("waba1", { event: "PARTNER_REMOVED", phone_number: "5219999999999" })
    ).toEqual([]);
    expect(mocks.marcar).not.toHaveBeenCalled();
  });

  it("el log lleva el motivo pero nunca el número", async () => {
    await processAccountUpdateValue("waba1", {
      event: "PARTNER_REMOVED",
      phone_number: "524623749518",
      disconnection_info: { reason: "USER_INITIATED" },
    });
    const linea = String(vi.mocked(console.info).mock.calls[0]![0]);
    expect(linea).toContain("USER_INITIATED");
    expect(linea).not.toContain("4623749518");
  });
});
