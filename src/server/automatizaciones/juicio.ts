import { z } from "zod";
import { extractJson } from "@/lib/ai";
import { presetDeBaseUrl } from "@/lib/ai/presets";
import { resolveAiProvider } from "@/lib/ai/provider";
import { pensarPorElCerebro } from "@/server/bot/llm-proxy";
import type { DiaPermitido, Franja } from "./calendario";

/**
 * 085 — El juicio: ¿retomamos esta conversación, qué día y por qué?
 *
 * Una llamada al modelo del negocio con su propia llave, por el
 * camino de `llm-proxy.ts`: la llave no sale del CRM y un 401 pausa la
 * credencial como siempre. El modelo elige un día de una LISTA y cita la frase
 * del cliente tal cual; el código comprueba las dos cosas. Si algo no
 * cuadra, el juicio vale `nada`: es más barato perder un seguimiento que
 * inventar uno.
 */

export type Autor = "cliente" | "negocio" | "equipo";
export type MensajeParaJuicio = { autor: Autor; texto: string; cuando: string };

export type EntradaJuicio = {
  negocio: string;
  agente: string;
  objetivo: string | null;
  instrucciones: string | null;
  ahoraLocal: string;
  dias: DiaPermitido[];
  mensajes: MensajeParaJuicio[];
  /** 085 — La conversación la lleva una persona (automatización con `conTraspaso`). */
  traspasada?: boolean;
};

export const MAX_MENSAJES_JUICIO = 60;
const MAX_TEXTO_MENSAJE = 600;

const TIPOS = ["promesa_pago", "promesa_compra", "pidio_tiempo", "otro"] as const;

const respuestaJuicio = z.object({
  accion: z.enum(["programar", "nada"]),
  dia: z.string().nullish(),
  franja: z.enum(["manana", "mediodia", "tarde"]).nullish(),
  motivo: z.string().nullish(),
  senal: z.string().nullish(),
  tipo: z.string().nullish(),
  queja: z.boolean().nullish(),
  no_contactar: z.boolean().nullish(),
  producto: z.string().nullish(),
  texto_previsto: z.string().nullish(),
});

export type Juicio =
  | {
      accion: "programar";
      dia: string;
      franja: Franja;
      motivo: string;
      senal: string;
      tipo: (typeof TIPOS)[number];
      producto: string | null;
      textoPrevisto: string | null;
      noContactar: false;
    }
  | { accion: "nada"; motivo: string; noContactar: boolean };

export function armarPromptJuicio(e: EntradaJuicio): { system: string; user: string } {
  const system = [
    `Eres quien revisa las conversaciones de WhatsApp de «${e.negocio}» para que ninguna venta se pierda por olvido.`,
    `El asistente del negocio se llama ${e.agente}. Tu trabajo NO es contestar al cliente: solo decides si conviene que el negocio le vuelva a escribir más adelante, qué día y por qué.`,
    "",
    "Decide «programar» SOLO si en la conversación hay una señal concreta del cliente que justifique retomar: prometió pagar o comprar en un momento («te pago el viernes», «mañana hago el pedido», «en la quincena»), pidió tiempo para decidir («lo consulto con mi esposa y te digo»), o quedó a medias un paso que él mismo empezó («sería transferencia» sin que le mandaran la cuenta).",
    "Decide «nada» si: no hay una señal así; el cliente dijo que no le interesa; es una queja, un reclamo o soporte; pidió que no le escriban; ya compró o ya quedó todo resuelto; o la última palabra la tiene el cliente con una pregunta sin contestar.",
    "Si el cliente pidió que no le escriban más, pon no_contactar en true. Si es una queja o un reclamo, pon queja en true.",
    "",
    "Reglas para el día:",
    "- Elige el día SOLO de la lista «Días posibles», copiando su fecha (AAAA-MM-DD). No calcules ni inventes fechas.",
    "- Si el cliente nombró un día, elige ese día de la lista. Si dijo «mañana», el día siguiente a hoy. Si dijo «en un par de horas», hoy. Si no dijo cuándo, el siguiente día de la lista que tenga sentido (normalmente mañana).",
    "- Si el día que nombró no está en la lista, elige el más cercano DESPUÉS de ese día.",
    "- franja: manana, mediodia o tarde, según lo que dijo el cliente (si no dijo, manana).",
    "",
    "senal: copia TAL CUAL, letra por letra, la frase del cliente que justifica el seguimiento (de un mensaje marcado «cliente»). No la resumas ni la corrijas.",
    "motivo: una línea corta, en español, para el equipo: «dijo que pagaba el viernes».",
    "producto: lo que el cliente quería comprar, en pocas palabras, o null.",
    "texto_previsto: el mensaje corto que le escribirías ese día, en el tono del negocio, sin precios ni promociones.",
    "",
    "Responde SOLO un objeto JSON con estas claves: accion, dia, franja, motivo, senal, tipo (promesa_pago | promesa_compra | pidio_tiempo | otro), queja, no_contactar, producto, texto_previsto.",
  ].join("\n");

  const partes: string[] = [];
  if (e.objetivo) partes.push(`Objetivo del negocio al retomar: ${e.objetivo}`);
  if (e.instrucciones) partes.push(`Instrucciones del dueño (mandan sobre tu criterio, pero no sobre las reglas de arriba):\n${e.instrucciones}`);
  partes.push(
    "En la conversación, «cliente» es el cliente, «negocio» el asistente o un mensaje automático, y «equipo» una persona del negocio que escribió a mano."
  );
  if (e.traspasada) {
    partes.push(
      "Esta conversación la lleva una persona del equipo, que lleva varias horas sin escribirle. Programa SOLO si el cliente prometió algo concreto que sigue pendiente (pagar, mandar el comprobante, confirmar el pedido) y nadie del equipo lo resolvió ni quedó en encargarse. Si el equipo ya le contestó lo último que pidió, o el asunto es delicado, «nada»."
    );
  }
  partes.push(`Ahora es ${e.ahoraLocal} (hora del negocio).`);
  partes.push(
    `Días posibles:\n${e.dias.length ? e.dias.map((d) => `- ${d.dia} (${d.etiqueta}${d.esHoy ? ", hoy" : ""})`).join("\n") : "(ninguno: responde nada)"}`
  );
  partes.push(
    `Conversación (de la más vieja a la más reciente):\n${e.mensajes
      .slice(-MAX_MENSAJES_JUICIO)
      .map((m) => `[${m.cuando}] ${m.autor}: ${m.texto.slice(0, MAX_TEXTO_MENSAJE)}`)
      .join("\n")}`
  );
  return { system, user: partes.join("\n\n") };
}

/** Para comparar la frase citada: sin acentos, minúsculas, espacios simples. */
export function normalizar(s: string): string {
  return s
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[«»"“”'‘’]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Pura: el JSON del modelo → un juicio en el que se puede confiar, o `nada`
 * con el motivo de por qué no.
 */
export function validarJuicio(crudo: unknown, dias: readonly DiaPermitido[], delCliente: readonly string[]): Juicio {
  const r = respuestaJuicio.safeParse(crudo);
  if (!r.success) return { accion: "nada", motivo: "juicio_invalido:forma", noContactar: false };
  const j = r.data;
  const noContactar = j.no_contactar === true;
  if (noContactar) return { accion: "nada", motivo: "no_contactar", noContactar: true };
  if (j.queja === true) return { accion: "nada", motivo: "queja", noContactar: false };
  if (j.accion === "nada") return { accion: "nada", motivo: (j.motivo ?? "sin_senal").slice(0, 160) || "sin_senal", noContactar: false };

  if (!j.dia || !dias.some((d) => d.dia === j.dia)) return { accion: "nada", motivo: "juicio_invalido:dia", noContactar: false };
  const senal = (j.senal ?? "").trim();
  const buscada = normalizar(senal);
  if (buscada.length < 2 || !delCliente.some((t) => normalizar(t).includes(buscada))) {
    return { accion: "nada", motivo: "juicio_invalido:senal", noContactar: false };
  }
  const motivo = (j.motivo ?? "").trim().slice(0, 160);
  if (!motivo) return { accion: "nada", motivo: "juicio_invalido:motivo", noContactar: false };
  return {
    accion: "programar",
    dia: j.dia,
    franja: j.franja ?? "manana",
    motivo,
    senal: senal.slice(0, 300),
    tipo: TIPOS.find((t) => t === j.tipo) ?? "otro",
    producto: j.producto?.trim().slice(0, 120) || null,
    textoPrevisto: j.texto_previsto?.trim().slice(0, 600) || null,
    noContactar: false,
  };
}

export type Uso = { entrada: number; salida: number };

export type Llamada =
  | { ok: true; contenido: string; uso: Uso }
  | { ok: false; code: string; status: number };

/**
 * Los ajustes opcionales de la petición, según el proveedor. `reasoning` es
 * de OpenRouter: sin él, un modelo que piensa gasta el tope de salida
 * PENSANDO y devuelve el JSON vacío o cortado.
 */
export function ajustesOpcionales(
  baseUrl: string,
  e: { json: boolean; temperatura: number; maxTokens: number }
): Record<string, unknown> {
  return {
    temperature: e.temperatura,
    max_tokens: e.maxTokens,
    ...(e.json ? { response_format: { type: "json_object" } } : {}),
    ...(presetDeBaseUrl(baseUrl) === "openrouter" ? { reasoning: { effort: "minimal" } } : {}),
  };
}

/** Modelos que rechazaron los ajustes opcionales: se les habla sin ellos. */
const sinAjustes = new Set<string>();

/**
 * Una llamada a `chat/completions` con el modelo y la llave del negocio
 * (Ajustes → IA). El proveedor puede ser cualquiera compatible con OpenAI, y
 * no todos aceptan lo mismo (`max_tokens`, `temperature`, `response_format`):
 * si contesta 400 o 422, se reintenta con lo mínimo, modelo y mensajes. Un
 * ajuste para ahorrar tokens no puede costar el juicio.
 */
export async function llamarModelo(input: {
  organizationId: string;
  system: string;
  user: string;
  json: boolean;
  temperatura: number;
  maxTokens: number;
  timeoutMs: number;
  /** Mandar solo modelo y mensajes desde el principio (segundo intento). */
  minimo?: boolean;
}): Promise<Llamada> {
  const r = await resolveAiProvider(input.organizationId);
  if (!r.ok) return { ok: false, code: "sin_credencial", status: 402 };
  const { model, baseUrl } = r.provider;
  if (!model.trim()) return { ok: false, code: "sin_modelo", status: 500 };
  const clave = `${baseUrl}|${model}`;
  const una = async (minimo: boolean): Promise<Llamada> => {
    const res = await pensarPorElCerebro({
      organizationId: input.organizationId,
      ruta: "chat/completions",
      contentType: "application/json",
      cuerpoCrudo: JSON.stringify({
        model,
        messages: [
          { role: "system", content: input.system },
          { role: "user", content: input.user },
        ],
        ...(minimo ? {} : ajustesOpcionales(baseUrl, input)),
      }),
    });
    if (!res.ok) return { ok: false, code: res.code, status: res.status };
    if (res.status >= 400) return { ok: false, code: `proveedor_${res.status}`, status: res.status };
    try {
      const j = JSON.parse(res.cuerpo) as {
        choices?: { message?: { content?: string | null } }[];
        usage?: { prompt_tokens?: number; completion_tokens?: number };
      };
      return {
        ok: true,
        contenido: j.choices?.[0]?.message?.content ?? "",
        uso: { entrada: j.usage?.prompt_tokens ?? 0, salida: j.usage?.completion_tokens ?? 0 },
      };
    } catch {
      return { ok: false, code: "respuesta_ilegible", status: 502 };
    }
  };
  const llamada = async (): Promise<Llamada> => {
    const minimo = input.minimo === true || sinAjustes.has(clave);
    const primera = await una(minimo);
    if (minimo || primera.ok || (primera.status !== 400 && primera.status !== 422)) return primera;
    const segunda = await una(true);
    if (segunda.ok) {
      sinAjustes.add(clave);
      console.warn("[automatizaciones] el modelo no acepta los ajustes opcionales: se le habla sin ellos");
    }
    return segunda;
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const tarde = new Promise<Llamada>((resolve) => {
    timer = setTimeout(() => resolve({ ok: false, code: "timeout", status: 504 }), input.timeoutMs);
  });
  try {
    return await Promise.race([llamada(), tarde]);
  } finally {
    clearTimeout(timer);
  }
}

/** Juzga una conversación. Un reintento si el JSON viene roto (R5). */
export async function juzgar(
  organizationId: string,
  entrada: EntradaJuicio
): Promise<{ juicio: Juicio; uso: Uso } | { error: string; uso: Uso }> {
  const { system, user } = armarPromptJuicio(entrada);
  const delCliente = entrada.mensajes.filter((m) => m.autor === "cliente").map((m) => m.texto);
  const uso: Uso = { entrada: 0, salida: 0 };
  for (let intento = 0; intento < 2; intento++) {
    const r = await llamarModelo({ organizationId, system, user, json: true, temperatura: 0, maxTokens: 800, timeoutMs: 45_000, minimo: intento > 0 });
    if (!r.ok) return { error: r.code, uso };
    uso.entrada += r.uso.entrada;
    uso.salida += r.uso.salida;
    const crudo = extractJson(r.contenido);
    if (crudo !== null && typeof crudo === "object") return { juicio: validarJuicio(crudo, entrada.dias, delCliente), uso };
  }
  return { juicio: { accion: "nada", motivo: "juicio_ilegible", noContactar: false }, uso };
}
