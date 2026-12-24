import { afterEach, describe, expect, it } from "vitest";
import { countVariables } from "@/lib/templates";
import { settingsSections } from "@/lib/nav";
import { parseAvisosEquipoFlag, soloConAvisosEquipo } from "@/server/avisos-equipo/flag";
import {
  PLANTILLA,
  VARIABLES_DEL_AVISO,
  describirCliente,
  enmascarar,
  limpiarParametro,
  motivo,
  normalizarNumero,
} from "@/server/avisos-equipo/textos";

/** 086 — La lógica pura de los avisos al equipo. */

describe("la bandera AVISOS_EQUIPO", () => {
  const antes = process.env.AVISOS_EQUIPO;
  afterEach(() => {
    if (antes === undefined) delete process.env.AVISOS_EQUIPO;
    else process.env.AVISOS_EQUIPO = antes;
  });

  it("apagada por defecto y ante un valor raro", () => {
    for (const v of [undefined, "", "off", "onn"]) expect(parseAvisosEquipoFlag(v)).toBe(false);
    for (const v of ["on", " ON ", "sí", "1"]) expect(parseAvisosEquipoFlag(v)).toBe(true);
  });

  it("apagada, la ruta es 404 y ni corre", async () => {
    delete process.env.AVISOS_EQUIPO;
    let corrio = false;
    const ruta = soloConAvisosEquipo(async () => {
      corrio = true;
      return new Response("ok");
    });
    expect((await ruta()).status).toBe(404);
    expect(corrio).toBe(false);
    process.env.AVISOS_EQUIPO = "on";
    expect((await ruta()).status).toBe(200);
  });

  it("Ajustes solo la nombra si se la pasan", () => {
    const rutas = (avisos: boolean) => settingsSections({ avisos }).flatMap((s) => s.links.map((l) => l.href));
    expect(rutas(false)).not.toContain("/settings/alerts");
    expect(rutas(true)).toContain("/settings/alerts");
  });
});

describe("números", () => {
  it("acepta el código de país con cualquier formato", () => {
    expect(normalizarNumero("+52 55 0000 0000")).toBe("525500000000");
    expect(normalizarNumero("0052 (55) 0000-0000")).toBe("525500000000");
    // El 1 de los móviles de México sobra, como en el resto del CRM.
    expect(normalizarNumero("5215500000000")).toBe("525500000000");
  });
  it("rechaza diez dígitos, letras y vacío", () => {
    for (const v of ["5500000000", "", "hola", "52 55 abc", "1234567890123456"]) expect(normalizarNumero(v)).toBeNull();
  });
  it("solo enseña los últimos cuatro", () => {
    expect(enmascarar("525500001234")).toBe("••• 1234");
  });
});

describe("plantilla y parámetros", () => {
  it("tres variables, sin empezar ni terminar en una, con un ejemplo cada una", () => {
    for (const p of Object.values(PLANTILLA)) {
      expect(countVariables(p.body)).toBe(VARIABLES_DEL_AVISO);
      expect(p.examples).toHaveLength(VARIABLES_DEL_AVISO);
      expect(p.body).not.toMatch(/^\s*\{\{|\}\}\s*$/);
    }
  });
  it("quita lo que Meta rechaza y corta sin partir un emoji", () => {
    expect(limpiarParametro("  hola\n\ntú\t\t    ya ")).toBe("hola tú ya");
    expect(limpiarParametro("😀😀😀😀", 3)).toBe("😀😀…");
  });
  it("nunca queda vacío: Meta rechaza un parámetro sin texto", () => {
    expect(describirCliente("es", "  ")).toBe("Sin nombre");
    expect(describirCliente("es", "Ana", "quiero\nuna tienda")).toBe("Ana: «quiero una tienda»");
    expect(motivo("es", "algo_nuevo")).toBe("Necesita a una persona");
    expect(motivo("pt-BR", "espera", { min: 15 })).toBe("Está há 15 minutos esperando resposta");
  });
});
