import { z } from "zod";
import { chatJson } from "@/lib/ai";
import { buildJudgePrompt } from "@/server/ai/prompts";

/** Veredicto estructurado del juez (FR-032, contrato ai.md). */
export const Verdict = z.object({
  veredicto: z.enum(["verde", "amarillo", "rojo"]),
  hallazgos: z.array(
    z.object({
      tipo: z.enum(["alucinacion", "fuera_de_kb", "debio_escalar", "tono"]),
      evidencia: z.string(),
      // #193: hay modelos (Claude Haiku, entre otros) que mandan
      // `"sugerencia": null` en vez de omitir el campo. Es lo mismo que «sin
      // sugerencia»; rechazarlo dejaba el caso en judge_failed y fuera del
      // score. El tipo de salida no cambia: null se vuelve undefined.
      sugerencia: z
        .object({ pregunta: z.string(), respuesta: z.string() })
        .nullish()
        .transform((s) => s ?? undefined),
    })
  ),
});

export type VerdictType = z.infer<typeof Verdict>;

export type JudgeOutcome =
  | { status: "done"; verdict: VerdictType }
  | { status: "judge_failed"; detail: string };

/**
 * UNA llamada del juez por conversación. Los reintentos viven dentro de
 * chatJson; si aun así la salida es inválida, el caso queda judge_failed —
 * visible en el reporte y excluido del score (computeScore). La corrida continúa.
 */
export async function judgeCase(input: {
  /** De quién es la configuración de IA con la que juzga. */
  organizationId: string;
  personaKey: string;
  transcript: { role: "cliente" | "agente" | "sistema"; text: string }[];
  kbText: string;
  behaviorText: string;
}): Promise<JudgeOutcome> {
  const { system, user } = buildJudgePrompt({
    persona: input.personaKey,
    transcript: input.transcript,
    kbText: input.kbText,
    behaviorText: input.behaviorText,
  });
  const result = await chatJson(
    Verdict,
    [
      { role: "system", content: system },
      { role: "user", content: user },
    ],
    { judge: true, organizationId: input.organizationId }
  );
  if (!result.ok) {
    // Diagnóstico operativo: el caso queda visible como judge_failed y aquí
    // queda el porqué (incluye el raw= truncado del proveedor).
    console.error(
      `[lab] juez falló para ${input.personaKey}: ${result.error} — ${result.detail}`
    );
    return { status: "judge_failed", detail: result.detail };
  }
  return { status: "done", verdict: result.data };
}

/**
 * Score 0-100: % ponderado de conversaciones verdes (FR-033).
 * verde = 1 · amarillo = 0.5 · rojo = 0.
 *
 * #211 — `agent_failed` SÍ cuenta, como cero: el agente no contestó y eso es
 * lo peor que le puede pasar a un cliente. Antes quedaba fuera del
 * denominador, así que mientras más casos fallaba el agente, más alto salía
 * el número (5 sin respuesta + 1 verde daba 100).
 *
 * `judge_failed` sigue fuera: ahí falló el juez, no el agente, y castigar al
 * agente por un hipo del proveedor también mentiría. La pantalla avisa
 * cuántos casos quedaron sin veredicto.
 */
export function computeScore(
  cases: { status: string; veredicto: string | null }[]
): number | null {
  const judged = cases.filter(
    (c) => c.status === "done" && c.veredicto !== null
  );
  const sinRespuesta = cases.filter((c) => c.status === "agent_failed").length;
  const denominador = judged.length + sinRespuesta;
  if (denominador === 0) return null;
  const points = judged.reduce((acc, c) => {
    if (c.veredicto === "verde") return acc + 1;
    if (c.veredicto === "amarillo") return acc + 0.5;
    return acc;
  }, 0);
  return Math.round((100 * points) / denominador);
}
