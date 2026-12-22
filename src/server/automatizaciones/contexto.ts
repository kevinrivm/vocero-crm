import { asc, desc, eq, isNull, sql } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { scoped } from "@/lib/db/tenant";
import { isValidTimeZone } from "@/lib/time/slots";
import { DEFAULT_TIMEZONE } from "@/server/agenda/settings";
import { etiquetaLocal } from "./calendario";
import type { Politica } from "./catalogo";
import type { Autor, MensajeParaJuicio } from "./juicio";
import { conocimientoComoTexto } from "./redaccion";
import type { AgenteParaRedaccion } from "./redaccion";

/**
 * 085 — Lo que el juicio y la redacción necesitan saber del negocio y de la
 * conversación. Todo por `scoped()`.
 */

/** Lo que no es texto, como lo lee la IA: que mandó algo y qué. */
const NOMBRE_DEL_TIPO: Record<string, string> = {
  image: "una imagen",
  audio: "una nota de voz",
  video: "un video",
  document: "un documento",
  sticker: "un sticker",
  location: "una ubicación",
  contacts: "un contacto",
};

/** Pura: un mensaje como texto para el juicio y la redacción. */
export function comoTexto(m: { type: string; text: string | null }): string {
  const texto = m.text?.trim() ?? "";
  if (["text", "button", "interactive", "template"].includes(m.type)) return texto;
  const que = NOMBRE_DEL_TIPO[m.type] ?? "un archivo";
  return texto ? `[Mandó ${que}] ${texto}` : `[Mandó ${que}]`;
}

export type Negocio = {
  nombre: string;
  zona: string;
  /** false = nadie la ha dicho todavía y `zona` es la de por defecto. */
  zonaConfirmada: boolean;
  politica: Politica;
  agente: AgenteParaRedaccion;
};

export async function cargarNegocio(organizationId: string): Promise<Negocio> {
  const db = getDb();
  const [org] = await db
    .select({ name: schema.organization.name })
    .from(schema.organization)
    .where(eq(schema.organization.id, organizationId))
    .limit(1);
  const [p] = await db
    .select()
    .from(schema.agentProfile)
    .where(scoped(schema.agentProfile.organizationId, organizationId))
    .limit(1);
  // La zona es del negocio, no de la agenda: se lee aunque `AGENDA` esté apagada.
  const [cal] = await db
    .select({ zona: schema.calendarSettings.timezone })
    .from(schema.calendarSettings)
    .where(scoped(schema.calendarSettings.organizationId, organizationId))
    .limit(1);
  const zonaConfirmada = !!cal && isValidTimeZone(cal.zona);
  return {
    nombre: org?.name ?? "el negocio",
    zona: zonaConfirmada ? cal.zona : DEFAULT_TIMEZONE,
    zonaConfirmada,
    politica: {
      inicio: p?.followupHoursStart ?? 540,
      fin: p?.followupHoursEnd ?? 1200,
      dias: p?.followupDays ?? [1, 2, 3, 4, 5, 6],
      topeDia: p?.followupMaxPerDay ?? 1,
      topeSemana: p?.followupMaxPerWeek ?? 2,
    },
    agente: {
      name: p?.name ?? "Asistente",
      tone: p?.tone ?? null,
      instructions: p?.instructions ?? null,
      escalationRules: p?.escalationRules ?? null,
      sector: p?.sector ?? null,
    },
  };
}

export async function cargarConocimiento(organizationId: string): Promise<string> {
  const kb = await getDb()
    .select()
    .from(schema.kbEntry)
    .where(scoped(schema.kbEntry.organizationId, organizationId))
    .orderBy(asc(schema.kbEntry.createdAt));
  return conocimientoComoTexto(kb);
}

/**
 * 085 — Quién escribió cada mensaje, para el juicio: `equipo` es una
 * persona (desde la Bandeja o desde el teléfono); `negocio`, el asistente o un
 * envío automático (plantillas, seguimientos).
 */
export function autorDelMensaje(f: { direction: string; origin: string; automatico: boolean }): Autor {
  if (f.direction === "in") return "cliente";
  if ((f.origin === "operator" || f.origin === "manual") && !f.automatico) return "equipo";
  return "negocio";
}

/** Los últimos `n` mensajes como texto, de la más vieja a la más reciente. */
export async function cargarMensajes(
  organizationId: string,
  conversationId: string,
  zona: string,
  n: number
): Promise<MensajeParaJuicio[]> {
  const m = schema.message;
  const filas = await getDb()
    .select({
      direction: m.direction,
      type: m.type,
      text: m.text,
      status: m.status,
      createdAt: m.createdAt,
      origin: m.origin,
      // 085 — Los seguimientos automáticos salen como mensajes del
      // negocio sin IA: no son de una persona aunque su origen lo parezca.
      automatico: sql<boolean>`exists (select 1 from ${schema.scheduledFollowup} sf where sf.organization_id = ${organizationId} and sf.message_id = ${m.id})`,
    })
    .from(m)
    // Lo que alguien borró en WhatsApp no se le da a leer a la IA.
    .where(scoped(m.organizationId, organizationId, eq(m.conversationId, conversationId), isNull(m.deletedAt)))
    .orderBy(desc(m.createdAt))
    .limit(n);
  return filas
    .reverse()
    .filter((f) => f.direction === "in" || f.status !== "failed")
    .map((f) => ({
      autor: autorDelMensaje(f),
      texto: comoTexto({ type: f.type, text: f.text }),
      cuando: etiquetaLocal(f.createdAt, zona),
    }))
    .filter((f) => f.texto);
}
