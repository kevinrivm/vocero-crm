import { describe, expect, it } from "vitest";
import { CLAVES_SECTOR, SECTORES, sectorDe } from "@/lib/agent-sectores";
import { cerebroSinSector, type BrainHealthDto } from "@/lib/brain-status";
import { es, ptBR } from "@/lib/i18n/messages";
import { armarPromptRedaccion, type EntradaRedaccion } from "@/server/automatizaciones/redaccion";
import { fetchBrainHealth } from "@/server/bot/status";
import contratoV1 from "@/server/api-v1/openapi.json";

const salud = (extra: Partial<BrainHealthDto> = {}): BrainHealthDto => ({
  reachable: true,
  host: "nea:8000",
  checkedAt: "2026-12-22T00:00:00.000Z",
  ...extra,
});

describe("067 — catálogo de sectores", () => {
  it("cada texto que se ve en pantalla está en los dos idiomas", () => {
    for (const s of SECTORES) {
      for (const texto of [s.etiqueta, s.descripcion, s.reglas]) {
        expect(Object.hasOwn(es, texto), texto).toBe(true);
        expect(Object.hasOwn(ptBR, texto), texto).toBe(true);
      }
    }
  });

  it("la API v1 publica las mismas claves que valida", () => {
    const put = contratoV1.paths["/agent/profile"].put;
    expect(put.requestBody.content["application/json"].schema.properties.sector.enum).toEqual([...CLAVES_SECTOR]);
  });

  it("una clave heredada de Object no es un sector", () => {
    for (const raro of ["constructor", "__proto__", "", null, undefined]) expect(sectorDe(raro).clave).toBe("general");
  });
});

describe("067 — el cerebro conectado, ¿conoce el sector?", () => {
  it("avisa solo si está en línea y no lo anuncia", () => {
    expect(cerebroSinSector("estetica_salud", salud())).toBe(true);
    expect(cerebroSinSector("estetica_salud", salud({ sectors: ["otro"] }))).toBe(true);
    expect(cerebroSinSector("estetica_salud", salud({ sectors: ["estetica_salud"] }))).toBe(false);
    expect(cerebroSinSector("estetica_salud", salud({ reachable: false }))).toBe(false);
    expect(cerebroSinSector("estetica_salud", null)).toBe(false);
    expect(cerebroSinSector("general", salud())).toBe(false);
  });

  it("lee `sectors` del /health y descarta lo que no sea una clave", async () => {
    const leer = (sectors: unknown) =>
      fetchBrainHealth("http://nea:8000/health", {
        fetchImpl: (async () => Response.json({ status: "ok", sectors })) as unknown as typeof fetch,
      });
    expect((await leer(["estetica_salud", 7, "", "x".repeat(99)])).sectors).toEqual(["estetica_salud"]);
    expect((await leer("estetica_salud")).sectors).toBeUndefined();
    expect((await leer(undefined)).reachable).toBe(true);
  });
});

describe("067 — los seguimientos los redacta el CRM: siguen las reglas del sector", () => {
  const prompt = (sector: string | null) =>
    armarPromptRedaccion({
      negocio: "Clínica",
      agente: { name: "Sofi", tone: null, instructions: null, escalationRules: null, sector },
      conocimiento: "",
      objetivo: null,
      instrucciones: null,
      motivo: "quedó pendiente",
      senal: null,
      nombreCliente: "Ana",
      ahoraLocal: "martes",
      mensajes: [],
    } satisfies EntradaRedaccion).system;

  it("con sector las trae; sin él, el prompt no cambia", () => {
    const reglas = sectorDe("estetica_salud").seguimiento;
    expect(reglas.length).toBeGreaterThan(0);
    for (const r of reglas) {
      expect(prompt("estetica_salud")).toContain(r);
      expect(prompt(null)).not.toContain(r);
    }
    expect(prompt("ya-no-existe")).toBe(prompt(null));
  });
});
