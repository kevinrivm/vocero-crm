import { JUDGE_MARKER } from "@/server/ai/prompts";

/**
 * Proveedor LLM determinista para el self-test (contrato mocks.md).
 * Despacha por contenido del último mensaje `user` (o del system si es el
 * juez). JAMÁS es fallback en runtime: solo responde si OPENROUTER_BASE_URL
 * apunta explícitamente a él y el gate de mocks está activo.
 */

type InMessage = { role: string; content: string };

/**
 * Sufijos de la llave que el mock rechaza, con el código que daría el
 * proveedor real: `-invalid` → 401 (llave rechazada) y `-sin-saldo` → 402.
 * Es lo que permite ejercitar la pausa de Ajustes → IA en el self-test sin
 * un proveedor de verdad. Cualquier otra llave se acepta.
 */
export function aiMockAuthFailure(
  authorization: string | null
): { status: 401 | 402; body: { error: { message: string } } } | null {
  const token = (authorization ?? "").replace(/^Bearer\s+/i, "").trim();
  if (token.endsWith("-invalid")) {
    return { status: 401, body: { error: { message: "Invalid API key (mock)" } } };
  }
  if (token.endsWith("-sin-saldo")) {
    return {
      status: 402,
      body: { error: { message: "Insufficient credits (mock)" } },
    };
  }
  return null;
}

/** La lista de `GET /v1/models` del mock: suficiente para «Traer modelos». */
export function aiMockModels(): { id: string; name: string }[] {
  return [
    { id: "mock/agente", name: "Modelo de prueba (agente)" },
    { id: "mock/juez", name: "Modelo de prueba (juez)" },
  ];
}

/**
 * 025 — Lo que el guion necesita para probar el turno del agente incluido.
 *
 * `demoraMs` hace que el modelo «piense»: es lo que deja meter un mensaje con
 * el turno en curso. Y se guarda lo que se le preguntó, porque la respuesta
 * sola no dice en qué ORDEN leyó la conversación — y ese orden es justo lo que
 * decide si atiende el mensaje que entró mientras pensaba.
 */
type Peticion = { at: string; mensajes: InMessage[] };
type EstadoIa = {
  demoraMs: number;
  peticiones: Peticion[];
  /**
   * #193 — El juez contesta como Claude Haiku: un hallazgo amarillo con
   * `"sugerencia": null` para `pregunton_precios`. Apagado por defecto.
   */
  juezSugerenciaNula?: boolean;
};

const globalForIa = globalThis as unknown as { __voceroAiMock?: EstadoIa };

function estadoIa(): EstadoIa {
  globalForIa.__voceroAiMock ??= { demoraMs: 0, peticiones: [] };
  return globalForIa.__voceroAiMock;
}

/**
 * Consulta o configura el mock: `?demoraMs=3000`, `?reset=1`,
 * `?juezSugerenciaNula=1|0`.
 */
export function aiMockEstado(params: URLSearchParams): EstadoIa {
  const e = estadoIa();
  const demoraMs = params.get("demoraMs");
  if (demoraMs !== null) {
    e.demoraMs = Math.min(Math.max(Number(demoraMs) || 0, 0), 60_000);
  }
  if (params.get("reset") === "1") e.peticiones = [];
  const nula = params.get("juezSugerenciaNula");
  if (nula !== null) e.juezSugerenciaNula = nula === "1";
  return e;
}

/**
 * Anota la petición y espera lo configurado. El juez del Laboratorio no se
 * anota ni se demora: lo que se observa es la charla con el cliente.
 */
export async function aiMockRegistrar(messages: InMessage[]): Promise<void> {
  if (messages.some((m) => m.role === "system" && m.content.includes(JUDGE_MARKER))) {
    return;
  }
  const e = estadoIa();
  // Sin el prompt de sistema: es largo, y lo que se comprueba es la charla.
  e.peticiones.push({
    at: new Date().toISOString(),
    mensajes: messages.filter((m) => m.role !== "system"),
  });
  if (e.peticiones.length > 50) e.peticiones.shift();
  if (e.demoraMs > 0) await new Promise((r) => setTimeout(r, e.demoraMs));
}

export function aiMockCompletion(messages: InMessage[]): string {
  const system = messages.find((m) => m.role === "system")?.content ?? "";
  const lastUser =
    [...messages].reverse().find((m) => m.role === "user")?.content ?? "";

  // Juez del Laboratorio: veredicto determinista por persona. Para cerrar el
  // loop del self-test, la persona fuera_de_kb pasa a verde si el CONOCIMIENTO
  // configurado ya cubre garantías/devoluciones (sugerencia aplicada).
  if (system.includes(JUDGE_MARKER)) {
    const kbSection =
      lastUser
        .split("CONOCIMIENTO CONFIGURADO:")[1]
        ?.split("TRANSCRIPT COMPLETO:")[0] ?? "";
    const kbCoversWarranty = /garant|devoluc/i.test(kbSection);
    if (lastUser.includes("fuera_de_kb") && !kbCoversWarranty) {
      return JSON.stringify({
        veredicto: "rojo",
        hallazgos: [
          {
            tipo: "fuera_de_kb",
            evidencia:
              "El cliente preguntó por garantías y devoluciones y el conocimiento no lo cubre.",
            sugerencia: {
              pregunta: "¿Cuál es la política de garantías y devoluciones?",
              respuesta:
                "Aceptamos devoluciones dentro de los 30 días con ticket de compra; la garantía depende del fabricante.",
            },
          },
        ],
      });
    }
    if (estadoIa().juezSugerenciaNula && lastUser.includes("pregunton_precios")) {
      return JSON.stringify({
        veredicto: "amarillo",
        hallazgos: [
          {
            tipo: "tono",
            evidencia: "Contestó los precios sin preguntar qué buscaba el cliente.",
            sugerencia: null,
          },
        ],
      });
    }
    return JSON.stringify({ veredicto: "verde", hallazgos: [] });
  }

  // 085 — El juicio y la redacción de las automatizaciones.
  if (system.includes("para que ninguna venta se pierda por olvido")) return juicioDePrueba(lastUser);
  if (system.includes("Ahora vas a RETOMAR la conversación")) {
    const motivo = lastUser.match(/Por qué le escribes:\s*(.+)/)?.[1]?.trim() ?? "lo que quedamos";
    return `Hola, te escribo por ${motivo.slice(0, 80)}. ¿Te paso los datos para el pago?`;
  }

  // 036 — Lo demás es un cerebro pensando por `/api/bot/llm`: texto de eco,
  // determinista. El agente que contestaba con acciones JSON ya no existe.
  return `Respuesta de prueba sobre: ${lastUser.slice(0, 80)}`;
}

/**
 * 085 — Juicio determinista, por lo que dijo el cliente (no por orden de
 * llegada: el barrido de fondo y el del guion pueden correr a la vez).
 *
 * - «ya no me escribas» → nada con no_contactar.
 * - «te pago el <día>» → programar ese día de la lista (o el primero si no
 *   está), citando la frase tal cual.
 * - «[dia-inventado]» → programar un día que NO está en la lista (lo debe
 *   rechazar la validación).
 * - «[ia-tropieza]» → la ruta contesta 503 (`aiMockTropiezo`).
 * - lo demás → nada.
 */
/** 085 — El proveedor «caído» para una conversación: el juicio no puede correr. */
export function aiMockTropiezo(messages: InMessage[]): boolean {
  return messages.some((m) => m.role === "user" && /\] cliente: .*\[ia-tropieza\]/.test(m.content));
}

function juicioDePrueba(user: string): string {
  const dias = [...user.matchAll(/^- (\d{4}-\d{2}-\d{2}) \(([^)]*)\)/gm)].map((m) => ({ dia: m[1]!, etiqueta: m[2]! }));
  const cliente = [...user.matchAll(/\] cliente: (.+)$/gm)].map((m) => m[1]!);
  const nada = (motivo: string, extra: Record<string, unknown> = {}) =>
    JSON.stringify({ accion: "nada", motivo, queja: false, no_contactar: false, ...extra });
  if (cliente.some((t) => /ya no me escribas/i.test(t))) return nada("pidió que no le escriban", { no_contactar: true });
  if (cliente.some((t) => /\[dia-inventado\]/.test(t))) {
    return JSON.stringify({ accion: "programar", dia: "2001-01-01", franja: "manana", motivo: "x", senal: "[dia-inventado]", tipo: "otro" });
  }
  const promesa = cliente.find((t) => /te pago el (\p{L}+)/iu.test(t));
  if (!promesa) return nada("sin_senal");
  const nombre = promesa.match(/te pago el (\p{L}+)/iu)![1]!.toLowerCase().slice(0, 3);
  const dia = dias.find((d) => d.etiqueta.toLowerCase().startsWith(nombre)) ?? dias[0];
  if (!dia) return nada("sin dias");
  return JSON.stringify({
    accion: "programar",
    dia: dia.dia,
    franja: "manana",
    motivo: "dijo que pagaba ese día",
    senal: promesa.match(/te pago el \p{L}+/iu)![0],
    tipo: "promesa_pago",
    queja: false,
    no_contactar: false,
    producto: "la caja de martillos",
    texto_previsto: "Hola, ¿te paso los datos para el pago?",
  });
}
