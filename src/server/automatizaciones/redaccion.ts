import { sectorDe } from "@/lib/agent-sectores";
import { llamarModelo, type MensajeParaJuicio, type Uso } from "./juicio";

/**
 * 085 — La redacción, a la hora de enviar y con la ventana abierta (R3).
 *
 * La hace el CRM y no el cerebro: el cerebro contesta a un cliente que acaba
 * de escribir, y aquí habló último el negocio. Recibe lo mismo que el agente
 * sabe del negocio (perfil y conocimiento vigentes) para que suene igual y no
 * repita un precio que ya no existe. Si falla, el motor manda el respaldo.
 */

export const MAX_CONOCIMIENTO_REDACCION = 24_000;
export const MAX_TEXTO_REDACTADO = 600;
const MAX_MENSAJES_REDACCION = 40;

export type AgenteParaRedaccion = {
  name: string;
  tone: string | null;
  instructions: string | null;
  escalationRules: string | null;
  /** 067 — Clave del sector; null = General. */
  sector: string | null;
};

export type EntradaRedaccion = {
  negocio: string;
  agente: AgenteParaRedaccion;
  conocimiento: string;
  objetivo: string | null;
  instrucciones: string | null;
  motivo: string;
  senal: string | null;
  nombreCliente: string;
  ahoraLocal: string;
  mensajes: MensajeParaJuicio[];
};

/** Pura: el conocimiento como texto, recortado al tope. */
export function conocimientoComoTexto(
  kb: readonly { kind: string; question: string | null; answer: string | null; content: string | null }[]
): string {
  const partes = kb.map((k) => (k.kind === "block" ? (k.content ?? "").trim() : `P: ${(k.question ?? "").trim()}\nR: ${(k.answer ?? "").trim()}`));
  const todo = partes.filter(Boolean).join("\n\n");
  return todo.length > MAX_CONOCIMIENTO_REDACCION ? `${todo.slice(0, MAX_CONOCIMIENTO_REDACCION)}\n[…]` : todo;
}

export function armarPromptRedaccion(e: EntradaRedaccion): { system: string; user: string } {
  const a = e.agente;
  const system = [
    `Eres ${a.name}, quien atiende el WhatsApp de «${e.negocio}».`,
    a.tone ? `Tu tono: ${a.tone}` : "",
    a.instructions ? `Las reglas del negocio para ti:\n${a.instructions}` : "",
    a.escalationRules ? `Cuándo pasas a una persona:\n${a.escalationRules}` : "",
    "",
    "Ahora vas a RETOMAR la conversación: el cliente se quedó callado y tú le escribes primero.",
    "Escribe UN solo mensaje corto (una a tres frases, máximo 400 caracteres), natural, como lo escribiría una persona del negocio por WhatsApp.",
    "- Retoma justo lo que quedó pendiente (el motivo de abajo), con el nombre del cliente si lo tienes.",
    "- No digas que es un mensaje automático ni que eres una IA. No saludes como si fuera la primera vez.",
    "- NO menciones precios, promociones, descuentos ni fechas límite que no aparezcan en el conocimiento del negocio de abajo. Si no estás seguro de un dato, no lo pongas.",
    "- No prometas nada que el negocio no ofrezca en su conocimiento.",
    ...sectorDe(a.sector).seguimiento.map((r) => `- ${r}`),
    "- Escribe en el idioma en que ha escrito el cliente.",
    "- Sin Markdown: nada de asteriscos, títulos, listas ni enlaces con corchetes.",
    "- Termina con una pregunta fácil de contestar.",
    "",
    "Responde SOLO con el texto del mensaje, sin comillas ni explicaciones.",
  ]
    .filter((l, i, arr) => l !== "" || arr[i - 1] !== "")
    .join("\n");

  const partes: string[] = [];
  partes.push(`Conocimiento del negocio (lo único que puedes afirmar como dato):\n${e.conocimiento || "(vacío)"}`);
  if (e.objetivo) partes.push(`Lo que el negocio quiere lograr al retomar: ${e.objetivo}`);
  if (e.instrucciones) partes.push(`Indicaciones del dueño para este seguimiento:\n${e.instrucciones}`);
  partes.push(`Por qué le escribes: ${e.motivo}${e.senal ? ` (el cliente dijo: «${e.senal}»)` : ""}.`);
  partes.push(`Nombre del cliente: ${e.nombreCliente || "(no lo sabemos: no uses nombre)"}`);
  partes.push(`Ahora es ${e.ahoraLocal} (hora del negocio).`);
  partes.push(
    `Conversación (de la más vieja a la más reciente):\n${e.mensajes
      .slice(-MAX_MENSAJES_REDACCION)
      .map((m) => `[${m.cuando}] ${m.autor === "cliente" ? "cliente" : "negocio"}: ${m.texto.slice(0, 600)}`)
      .join("\n")}`
  );
  return { system, user: partes.join("\n\n") };
}

/**
 * Pura: el texto del modelo, listo para WhatsApp, o null si no sirve. Quita
 * el Markdown que algunos modelos ponen aunque se les pida que no y las
 * comillas que envuelven todo.
 */
export function limpiarTexto(crudo: string): string | null {
  let t = crudo.trim();
  t = t.replace(/^["“«']+|["”»']+$/g, "").trim();
  t = t.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, "$1 $2");
  t = t.replace(/\*\*([^*]+)\*\*/g, "$1").replace(/__([^_]+)__/g, "$1");
  t = t.replace(/^#{1,6}\s+/gm, "");
  t = t.replace(/`+/g, "");
  t = t.replace(/\n{3,}/g, "\n\n").trim();
  if (!t || t.length > MAX_TEXTO_REDACTADO) return null;
  if (/^(lo siento|no puedo|como (ia|modelo))/i.test(t)) return null;
  return t;
}

export async function redactar(
  organizationId: string,
  entrada: EntradaRedaccion
): Promise<{ texto: string; uso: Uso } | { error: string; uso: Uso }> {
  const { system, user } = armarPromptRedaccion(entrada);
  const r = await llamarModelo({ organizationId, system, user, json: false, temperatura: 0.4, maxTokens: 600, timeoutMs: 20_000 });
  if (!r.ok) return { error: r.code, uso: { entrada: 0, salida: 0 } };
  const texto = limpiarTexto(r.contenido);
  if (!texto) return { error: "texto_invalido", uso: r.uso };
  return { texto, uso: r.uso };
}
