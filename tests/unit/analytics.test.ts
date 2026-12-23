import { describe, expect, it } from "vitest";
import { comparable, delta, MIN_SAMPLE, rate } from "@/lib/analytics";
import { armarEmbudo, clasificarCierres, motivosDePerdida, type Desenlace } from "@/server/analytics/sales";
import { MAX_ANUNCIOS, unirAnuncios, unirFuentes } from "@/server/analytics/ads";
import { escalaLimpia, etiqueta } from "@/components/results/time-bars";

/**
 * 019 — La aritmética de la pantalla Resultados (portada de Vocero Cloud, sin
 * los casos del gasto publicitario ni de la probabilidad de cierre).
 *
 * Toda tasa de la pantalla pasa por `rate`. Estas pruebas son lo que permite
 * que la UI no divida nunca.
 */

describe("rate", () => {
  it("sin denominador devuelve null, no cero", () => {
    // Cero por ciento significa "lo intenté y falló". Null significa "no ha
    // pasado nada todavía". La pantalla los dice con palabras distintas.
    const r = rate(0, 0);
    expect(r.value).toBeNull();
    expect(r.sample).toBe(0);
    expect(r.reliable).toBe(false);
  });

  it("el denominador viaja SIEMPRE con el porcentaje", () => {
    expect(rate(1, 2).sample).toBe(2);
  });

  it("marca la muestra chica en vez de esconderla", () => {
    // 1 de 1 es 100 %, y presentarlo como firme sería mentir con la verdad.
    const flaca = rate(1, 1);
    expect(flaca.value).toBe(100);
    expect(flaca.reliable).toBe(false);
    expect(rate(5, MIN_SAMPLE).reliable).toBe(true);
  });

  it("redondea a entero", () => {
    expect(rate(1, 3).value).toBe(33);
    expect(rate(2, 3).value).toBe(67);
  });

  it("un denominador negativo no revienta", () => {
    expect(rate(1, -5).value).toBeNull();
  });
});

describe("delta", () => {
  it("sin base previa es null, no un aumento infinito", () => {
    // De 0 a 8 no es "+800 %": es que antes no había con qué comparar.
    expect(delta(comparable(8, 0))).toBeNull();
  });

  it("calcula la variación en ambos sentidos", () => {
    expect(delta(comparable(12, 10))).toBe(20);
    expect(delta(comparable(8, 10))).toBe(-20);
  });
});

const desenlace = (d: Partial<Desenlace> & Pick<Desenlace, "leadId" | "kind">): Desenlace => ({
  lossReason: null,
  amountCents: null,
  currency: null,
  ...d,
});

describe("clasificarCierres", () => {
  it("cuenta el LEAD, y el dinero solo en la moneda del negocio", () => {
    const c = clasificarCierres(
      [
        desenlace({ leadId: "a", kind: "won", amountCents: 100_00, currency: "MXN" }),
        // Sin moneda = la del negocio al capturarlo.
        desenlace({ leadId: "b", kind: "won", amountCents: 50_00 }),
        // Otra moneda: se cuenta como trato, no se suma.
        desenlace({ leadId: "c", kind: "won", amountCents: 999_00, currency: "USD" }),
        // Sin monto: trato ganado, no suma ni entra al ticket promedio.
        desenlace({ leadId: "d", kind: "won" }),
        desenlace({ leadId: "e", kind: "lost", lossReason: "precio" }),
        // Volvió al embudo dentro del rango: no cerró nada.
        desenlace({ leadId: "f", kind: "open", amountCents: 70_00 }),
      ],
      "MXN"
    );
    expect(c.won).toEqual(["a", "b", "c", "d"]);
    expect(c.lost).toEqual(["e"]);
    expect(c.wonCents).toBe(150_00);
    expect(c.wonWithAmount).toBe(2);
  });
});

describe("motivosDePerdida", () => {
  it("sale del mismo desenlace: solo los perdidos, del más frecuente al menos", () => {
    const m = motivosDePerdida([
      desenlace({ leadId: "a", kind: "lost", lossReason: "precio" }),
      desenlace({ leadId: "b", kind: "lost", lossReason: "precio" }),
      // Sembrado por la migración: perdido sin motivo capturado.
      desenlace({ leadId: "c", kind: "lost" }),
      desenlace({ leadId: "d", kind: "won" }),
    ]);
    expect(m).toEqual([
      { reason: "precio", label: "Le pareció caro", count: 2 },
      { reason: "sin_registro", label: "Sin motivo registrado", count: 1 },
    ]);
  });
});

describe("armarEmbudo", () => {
  const etapas = [
    { id: "s1", name: "Nuevo", kind: "open" as const, position: 0 },
    { id: "s2", name: "Interesado", kind: "open" as const, position: 1 },
    { id: "s3", name: "Cotizado", kind: "open" as const, position: 2 },
    // Perdido con una posición alta: NO puede contar como "pasó por todas".
    { id: "sl", name: "Perdido", kind: "lost" as const, position: 9 },
    { id: "sw", name: "Cliente", kind: "won" as const, position: 3 },
  ];

  it("cada lead cuenta una vez por etapa y el acumulado solo corre sobre abiertas", () => {
    const pasos = armarEmbudo(etapas, [
      { maxOpenPos: 0, won: 0 }, // se quedó en Nuevo
      { maxOpenPos: 1, won: 0 }, // llegó a Interesado y se perdió
      { maxOpenPos: 2, won: 1 }, // hasta Cotizado y se ganó
      { maxOpenPos: 0, won: 1 }, // de Nuevo directo a Cliente
      { maxOpenPos: null, won: 0 }, // sus etapas ya no existen
    ]);
    expect(pasos.map((p) => [p.name, p.reached])).toEqual([
      ["Nuevo", 4],
      ["Interesado", 2],
      ["Cotizado", 1],
      ["Cliente", 2],
    ]);
    expect(pasos.find((p) => p.name === "Perdido")).toBeUndefined();
    // La proporción que pasa a la siguiente, con su denominador.
    expect(pasos[0]!.advanceRate).toEqual({ value: 50, sample: 4, reliable: false });
    expect(pasos.at(-1)!.advanceRate).toBeNull();
  });

  /** `n` leads con el mismo recorrido. */
  const leads = (n: number, maxOpenPos: number | null, won: number) =>
    Array.from({ length: n }, () => ({ maxOpenPos, won }));
  const resumen = (alcanzadas: { maxOpenPos: number | null; won: number }[]) =>
    armarEmbudo(etapas, alcanzadas).map((p) => [
      p.name,
      p.reached,
      p.advanceRate?.value ?? null,
      p.advanceRate?.sample ?? null,
    ]);

  it("los ganados que saltaron etapas cuentan en Ganado, no en la tasa de la última abierta", () => {
    // 10 leads: 1 pasa por todas y se gana, 3 se quedan en Cotizado, 5 van de
    // Nuevo directo a Cliente y 1 se queda en Nuevo. De los 4 de Cotizado se
    // ganó 1 = 25 %; dividir los 6 ganados entre esos 4 daba 150 %.
    expect(
      resumen([...leads(1, 2, 1), ...leads(3, 2, 0), ...leads(5, 0, 1), ...leads(1, 0, 0)])
    ).toEqual([
      ["Nuevo", 10, 40, 10],
      ["Interesado", 4, 100, 4],
      ["Cotizado", 4, 25, 4],
      ["Cliente", 6, null, null],
    ]);
  });

  it("también cuando el error no se notaba por quedar debajo de 100 %", () => {
    // 4 en Cotizado, 1 ganado; 2 ganados directos. Es 1 de 4, no 3 de 4.
    const cotizado = armarEmbudo(etapas, [
      ...leads(1, 2, 1),
      ...leads(3, 2, 0),
      ...leads(2, 0, 1),
    ])[2]!;
    expect(cotizado.advanceRate).toEqual({ value: 25, sample: 4, reliable: false });
  });

  it("sin saltos, cada tasa es el conteo siguiente entre el propio", () => {
    // 20 entran, 10 llegan a Interesado, 5 a Cotizado y 2 se ganan.
    expect(
      resumen([...leads(10, 0, 0), ...leads(5, 1, 0), ...leads(3, 2, 0), ...leads(2, 2, 1)])
    ).toEqual([
      ["Nuevo", 20, 50, 20],
      ["Interesado", 10, 50, 10],
      ["Cotizado", 5, 40, 5],
      ["Cliente", 2, null, null],
    ]);
  });

  it("una etapa a la que nadie llegó no tiene tasa, aunque haya ganados", () => {
    expect(resumen([...leads(2, 0, 1), ...leads(1, null, 1)])).toEqual([
      ["Nuevo", 2, 0, 2],
      ["Interesado", 0, null, 0],
      ["Cotizado", 0, null, 0],
      ["Cliente", 3, null, null],
    ]);
  });

  it("ninguna tasa sale de 0-100, con cualquier mezcla de recorridos", () => {
    // Cada recorrido posible (hasta dónde llegó × ganado o no), de 0 a 2 leads.
    const recorridos = [null, 0, 1, 2].flatMap((pos) => [0, 1].map((won) => ({ pos, won })));
    const fuera: string[] = [];
    for (let mezcla = 0; mezcla < 3 ** recorridos.length; mezcla++) {
      const alcanzadas = recorridos.flatMap(({ pos, won }, i) =>
        leads(Math.floor(mezcla / 3 ** i) % 3, pos, won)
      );
      for (const p of armarEmbudo(etapas, alcanzadas)) {
        const v = p.advanceRate?.value ?? null;
        if (v !== null && (v < 0 || v > 100)) fuera.push(`mezcla ${mezcla}, ${p.name}: ${v}`);
      }
    }
    expect(fuera.slice(0, 3)).toEqual([]);
  });

  it("sin etapa ganada configurada, el último paso sigue llamándose Ganado", () => {
    const pasos = armarEmbudo([etapas[0]!], [{ maxOpenPos: 0, won: 1 }]);
    expect(pasos.at(-1)).toMatchObject({ name: "Ganado", kind: "won", reached: 1 });
  });
});

describe("unirFuentes", () => {
  it("las seis fuentes en su orden fijo, solo las que tienen algo, y sin identificar al final", () => {
    const filas = unirFuentes(
      [
        { key: null, n: 3 },
        { key: "anuncio", n: 5 },
      ],
      [
        { key: "anuncio", leads: 4, won: 1 },
        { key: "referido", leads: 1, won: 1 },
      ]
    );
    expect(filas.map((f) => [f.value, f.conversations, f.leads, f.won])).toEqual([
      ["anuncio", 5, 4, 1],
      ["referido", 0, 1, 1],
      ["desconocida", 3, 0, 0],
    ]);
    expect(filas[0]!.label).toBe("Anuncio");
    expect(filas.at(-1)!.label).toBe("Sin identificar");
    // La tasa de la fila es ventas entre prospectos, calculada en el servidor.
    expect(filas[0]!.winRate).toEqual({ value: 25, sample: 4, reliable: false });
    expect(filas.at(-1)!.winRate.value).toBeNull();
  });
});

describe("unirAnuncios", () => {
  const meta = (key: string, extra: Partial<Parameters<typeof unirAnuncios>[0][number]> = {}) => ({
    key,
    sourceId: key.startsWith("ad_") ? null : key,
    sourceType: "ad",
    headline: `Titular ${key}`,
    imageAssetId: null,
    lastAt: 1_000,
    ...extra,
  });

  it("junta conversaciones y prospectos del mismo anuncio en una fila", () => {
    const [fila] = unirAnuncios(
      [{ ...meta("1202"), conversations: 3 }],
      [{ ...meta("1202", { imageAssetId: "ma_1" }), leads: 2, won: 1 }]
    );
    expect(fila).toMatchObject({
      key: "1202",
      conversations: 3,
      leads: 2,
      won: 1,
      winRate: { value: 50, sample: 2 },
      // La imagen llega en cualquiera de las dos vistas: se conserva.
      imageAssetId: "ma_1",
    });
  });

  it("un anuncio con prospectos pero sin conversaciones del periodo también sale", () => {
    const filas = unirAnuncios([], [{ ...meta("1203"), leads: 1, won: 0 }]);
    expect(filas).toHaveLength(1);
    expect(filas[0]).toMatchObject({ conversations: 0, leads: 1, won: 0 });
  });

  it("más conversaciones primero; a igualdad, más prospectos y luego el más reciente", () => {
    const filas = unirAnuncios(
      [
        { ...meta("viejo", { lastAt: 100 }), conversations: 2 },
        { ...meta("nuevo", { lastAt: 900 }), conversations: 2 },
        { ...meta("grande"), conversations: 7 },
        { ...meta("con-prospectos", { lastAt: 50 }), conversations: 2 },
      ],
      [{ ...meta("con-prospectos", { lastAt: 50 }), leads: 2, won: 0 }]
    );
    expect(filas.map((f) => f.key)).toEqual(["grande", "con-prospectos", "nuevo", "viejo"]);
    // El instante de orden no viaja al cliente.
    expect(filas[0]).not.toHaveProperty("lastAt");
  });

  it(`corta en ${MAX_ANUNCIOS} filas`, () => {
    const muchas = Array.from({ length: MAX_ANUNCIOS + 5 }, (_, i) => ({
      ...meta(`a${i}`),
      conversations: i + 1,
    }));
    const filas = unirAnuncios(muchas, []);
    expect(filas).toHaveLength(MAX_ANUNCIOS);
    expect(filas[0]!.conversations).toBe(MAX_ANUNCIOS + 5);
  });
});

describe("escala y etiquetas de la serie", () => {
  it("el tope es un número limpio que cubre el máximo", () => {
    expect(escalaLimpia(0)).toBe(1);
    expect(escalaLimpia(1)).toBe(1);
    expect(escalaLimpia(3)).toBe(5);
    expect(escalaLimpia(37)).toBe(50);
    expect(escalaLimpia(120)).toBe(200);
  });

  it("fechas cortas en español", () => {
    expect(etiqueta("2026-08-13")).toBe("13 ago");
    expect(etiqueta("2026-01")).toBe("ene 26");
  });
});
