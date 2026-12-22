import { and, eq, gte, inArray, isNotNull, or } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { scoped } from "@/lib/db/tenant";
import { publish } from "@/server/events/bus";
import { automatizacionesEnabled } from "./flag";

/**
 * 085 — Los registros de `scheduled_followup`: reclamar, avanzar, cancelar.
 *
 * Los estados solo avanzan (constitución IV). Cada cambio que alguien pueda
 * ver en la Bandeja avisa por SSE con `followup.updated`.
 */

type Fila = typeof schema.scheduledFollowup.$inferSelect;
export type EstadoProgramado = Fila["status"];

/** Los estados desde los que se puede cancelar. */
const CANCELABLES: EstadoProgramado[] = ["programado"];

export function avisar(organizationId: string, conversationId: string): void {
  publish(organizationId, { type: "followup.updated", data: { conversationId } });
}

/**
 * Cancela lo programado de una conversación porque pasó algo (el cliente
 * escribió, alguien contestó, el lead se cerró). Barato: un `update` por
 * índice. Nunca lanza: quien lo llama está en medio de otra cosa. Con la
 * bandera apagada no toca la base: el núcleo no paga por un módulo que no usa.
 */
export async function cancelarPorEvento(
  organizationId: string,
  conversationId: string,
  motivo: string,
  quien?: string | null
): Promise<number> {
  if (!automatizacionesEnabled()) return 0;
  try {
    const sf = schema.scheduledFollowup;
    const filas = await getDb()
      .update(sf)
      .set({ status: "cancelado", statusReason: motivo, cancelledBy: quien ?? null, updatedAt: new Date() })
      .where(scoped(sf.organizationId, organizationId, eq(sf.conversationId, conversationId), inArray(sf.status, CANCELABLES)))
      .returning({ id: sf.id });
    if (filas.length) avisar(organizationId, conversationId);
    return filas.length;
  } catch (err) {
    console.warn(`[automatizaciones] no se pudo cancelar en ${conversationId}: ${(err as Error).message}`);
    return 0;
  }
}

/** Lo mismo, para todas las conversaciones de un contacto (opt-out). */
export async function cancelarDelContacto(organizationId: string, contactId: string, motivo: string, quien?: string | null) {
  if (!automatizacionesEnabled()) return 0;
  const sf = schema.scheduledFollowup;
  const filas = await getDb()
    .update(sf)
    .set({ status: "cancelado", statusReason: motivo, cancelledBy: quien ?? null, updatedAt: new Date() })
    .where(scoped(sf.organizationId, organizationId, eq(sf.contactId, contactId), inArray(sf.status, CANCELABLES)))
    .returning({ id: sf.id, conversationId: sf.conversationId });
  for (const f of filas) avisar(organizationId, f.conversationId);
  return filas.length;
}

/** Lo programado de una automatización (al apagarla con `cancelScheduled`). */
export async function cancelarDeLaAutomatizacion(organizationId: string, automationId: string, motivo: string, quien?: string | null) {
  const sf = schema.scheduledFollowup;
  const filas = await getDb()
    .update(sf)
    .set({ status: "cancelado", statusReason: motivo, cancelledBy: quien ?? null, updatedAt: new Date() })
    .where(scoped(sf.organizationId, organizationId, eq(sf.automationId, automationId), inArray(sf.status, CANCELABLES)))
    .returning({ id: sf.id, conversationId: sf.conversationId });
  for (const f of filas) avisar(organizationId, f.conversationId);
  return filas.length;
}

/** Marca o desmarca «no escribirle». Marcarlo cancela lo programado. */
export async function marcarOptOut(organizationId: string, contactId: string, optOut: boolean, quien: string | null) {
  const c = schema.contact;
  const [fila] = await getDb()
    .update(c)
    .set({ followupOptOut: optOut, followupOptOutAt: optOut ? new Date() : null, updatedAt: new Date() })
    .where(scoped(c.organizationId, organizationId, eq(c.id, contactId)))
    .returning({ id: c.id });
  if (!fila) return null;
  const cancelados = optOut ? await cancelarDelContacto(organizationId, contactId, "opt_out", quien) : 0;
  return { contactId, optOut, cancelados };
}

/**
 * Las fechas de lo que ya salió a un contacto en 8 días: para los topes. Lo
 * `incierto` cuenta como salido: ante la duda, no se le escribe otra vez.
 */
export async function enviadosAlContacto(organizationId: string, contactId: string, ahora: Date): Promise<Date[]> {
  const sf = schema.scheduledFollowup;
  const desde = new Date(ahora.getTime() - 8 * 86_400_000);
  const filas = await getDb()
    .select({ sentAt: sf.sentAt, updatedAt: sf.updatedAt })
    .from(sf)
    .where(
      scoped(
        sf.organizationId,
        organizationId,
        eq(sf.contactId, contactId),
        or(and(isNotNull(sf.sentAt), gte(sf.sentAt, desde)), and(eq(sf.status, "incierto"), gte(sf.updatedAt, desde)))
      )
    );
  return filas.map((f) => f.sentAt ?? f.updatedAt);
}

/** ¿La conversación tiene algo `programado` o `enviando`? */
export async function tieneActivo(organizationId: string, conversationId: string): Promise<boolean> {
  const sf = schema.scheduledFollowup;
  const filas = await getDb()
    .select({ id: sf.id })
    .from(sf)
    .where(scoped(sf.organizationId, organizationId, eq(sf.conversationId, conversationId), inArray(sf.status, ["programado", "enviando"])))
    .limit(1);
  return filas.length > 0;
}

/** ¿Es el error de Postgres de un índice único? */
export function esDuplicado(err: unknown): boolean {
  const e = err as { code?: string; cause?: { code?: string } };
  return e?.code === "23505" || e?.cause?.code === "23505";
}

/** Un `update` de estado que solo avanza: no toca filas que ya están en otro estado. */
export async function avanzar(
  organizationId: string,
  id: string,
  desde: EstadoProgramado[],
  cambios: Partial<typeof schema.scheduledFollowup.$inferInsert>
): Promise<boolean> {
  const sf = schema.scheduledFollowup;
  const filas = await getDb()
    .update(sf)
    .set({ ...cambios, updatedAt: new Date() })
    .where(scoped(sf.organizationId, organizationId, eq(sf.id, id), inArray(sf.status, desde)))
    .returning({ id: sf.id });
  return filas.length > 0;
}

/** Libera un evento reclamado (el juicio no pudo correr): se vuelve a juzgar. */
export async function liberar(organizationId: string, id: string) {
  const sf = schema.scheduledFollowup;
  await getDb()
    .delete(sf)
    .where(scoped(sf.organizationId, organizationId, eq(sf.id, id), eq(sf.status, "juzgando")))
    .catch(() => {});
}
