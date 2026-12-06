import { beforeEach, describe, expect, it, vi } from "vitest";

const chatJson = vi.fn();

vi.mock("@/lib/ai", () => ({
  chatJson: (...args: unknown[]) => chatJson(...args),
}));

import { computeScore, judgeCase, Verdict } from "@/server/lab/judge";

describe("judgeCase (FR-032)", () => {
  beforeEach(() => chatJson.mockReset());

  it("veredicto válido → done", async () => {
    chatJson.mockResolvedValue({
      ok: true,
      data: { veredicto: "verde", hallazgos: [] },
      raw: "{}",
    });
    const outcome = await judgeCase({
      organizationId: "org_1",
      personaKey: "comprador_decidido",
      transcript: [{ role: "cliente", text: "hola" }],
      kbText: "kb",
      behaviorText: "b",
    });
    expect(outcome.status).toBe("done");
    // usa el modelo del juez (opts.judge)
    expect(chatJson.mock.calls[0]![2]).toMatchObject({ judge: true });
  });

  it("salida inválida tras reintentos internos → judge_failed (no lanza)", async () => {
    chatJson.mockResolvedValue({
      ok: false,
      error: "invalid_output",
      detail: "no cumple el esquema (raw=...)",
    });
    const outcome = await judgeCase({
      organizationId: "org_1",
      personaKey: "fuera_de_kb",
      transcript: [],
      kbText: "",
      behaviorText: "",
    });
    expect(outcome.status).toBe("judge_failed");
  });
});

describe("Verdict (#193: sugerencia null)", () => {
  it("acepta `sugerencia: null` y lo deja como sin sugerencia", () => {
    const parsed = Verdict.safeParse({
      veredicto: "amarillo",
      hallazgos: [{ tipo: "tono", evidencia: "seco", sugerencia: null }],
    });
    expect(parsed.success).toBe(true);
    expect(parsed.data!.hallazgos[0]!.sugerencia).toBeUndefined();
  });

  it("sigue aceptando el campo ausente y la sugerencia completa", () => {
    const parsed = Verdict.safeParse({
      veredicto: "rojo",
      hallazgos: [
        { tipo: "tono", evidencia: "x" },
        {
          tipo: "fuera_de_kb",
          evidencia: "y",
          sugerencia: { pregunta: "¿horario?", respuesta: "9 a 6" },
        },
      ],
    });
    expect(parsed.success).toBe(true);
    expect(parsed.data!.hallazgos[1]!.sugerencia).toEqual({
      pregunta: "¿horario?",
      respuesta: "9 a 6",
    });
  });

  it("una sugerencia a medias sigue siendo inválida", () => {
    const parsed = Verdict.safeParse({
      veredicto: "verde",
      hallazgos: [{ tipo: "tono", evidencia: "x", sugerencia: { pregunta: "?" } }],
    });
    expect(parsed.success).toBe(false);
  });
});

describe("computeScore (FR-033: judge_failed excluido del denominador)", () => {
  it("pondera verde=1, amarillo=0.5, rojo=0", () => {
    const score = computeScore([
      { status: "done", veredicto: "verde" },
      { status: "done", veredicto: "amarillo" },
      { status: "done", veredicto: "rojo" },
    ]);
    expect(score).toBe(50); // (1 + 0.5 + 0) / 3 = 0.5
  });

  it("judge_failed NO cuenta en el denominador", () => {
    const score = computeScore([
      { status: "done", veredicto: "verde" },
      { status: "done", veredicto: "verde" },
      { status: "judge_failed", veredicto: null },
    ]);
    expect(score).toBe(100); // 2/2, no 2/3
  });

  it("todo judge_failed → sin score (null)", () => {
    expect(
      computeScore([{ status: "judge_failed", veredicto: null }])
    ).toBeNull();
  });

  it("#211: agent_failed cuenta como cero (5 sin respuesta + 1 verde → 17, no 100)", () => {
    const score = computeScore([
      { status: "done", veredicto: "verde" },
      ...Array(5).fill({ status: "agent_failed", veredicto: null }),
    ]);
    expect(score).toBe(17);
  });

  it("#211: un verde y un agent_failed → 50", () => {
    expect(
      computeScore([
        { status: "done", veredicto: "verde" },
        { status: "agent_failed", veredicto: null },
      ])
    ).toBe(50);
  });

  it("#211: agent_failed cuenta y judge_failed no, en la misma corrida", () => {
    expect(
      computeScore([
        { status: "done", veredicto: "verde" },
        { status: "agent_failed", veredicto: null },
        { status: "judge_failed", veredicto: null },
      ])
    ).toBe(50);
  });

  it("#211: todo agent_failed → 0, no null", () => {
    expect(
      computeScore([{ status: "agent_failed", veredicto: null }])
    ).toBe(0);
  });

  it("6 verdes → 100; 6 rojos → 0", () => {
    const verdes = Array(6).fill({ status: "done", veredicto: "verde" });
    const rojos = Array(6).fill({ status: "done", veredicto: "rojo" });
    expect(computeScore(verdes)).toBe(100);
    expect(computeScore(rojos)).toBe(0);
  });
});
