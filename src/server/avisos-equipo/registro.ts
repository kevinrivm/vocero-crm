import { and, desc, eq, inArray } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { newId } from "@/lib/db/ids";
import { scoped } from "@/lib/db/tenant";
import { getEnv } from "@/lib/env";
import type { Locale } from "@/lib/i18n/locale";
import { getBranding } from "@/server/branding";
import { avisosEquipoEnabled } from "./flag";
import { describirCliente, limpiarParametro, motivo, type TipoDeAviso } from "./textos";

/** 086 — Dejar un aviso anotado. Enviarlo es del motor. */

export type AjustesDeAvisos = typeof schema.teamAlertSettings.$inferSelect;

export async function leerAjustes(organizationId: string): Promise<AjustesDeAvisos | null> {
  const t = schema.teamAlertSettings;
  const [fila] = await getDb().select().from(t).where(scoped(t.organizationId, organizationId)).limit(1);
  return fila ?? null;
}

export async function idiomaDe(organizationId: string): Promise<Locale> {
  return (await getBranding(organizationId)).locale;
}

export const enlaceDe = (conversationId: string) =>
  `${getEnv().APP_BASE_URL.replace(/\/+$/, "")}/inbox?conversation=${conversationId}`;

async function ultimoTexto(organizationId: string, conversationId: string): Promise<string | null> {
  const m = schema.message;
  const [fila] = await getDb()
    .select({ text: m.text })
    .from(m)
    .where(scoped(m.organizationId, organizationId, and(eq(m.conversationId, conversationId), eq(m.direction, "in"))))
    .orderBy(desc(m.createdAt))
    .limit(1);
  return fila?.text ?? null;
}

/** Una fila por número. Repetir el mismo hecho no agrega nada (índice único). */
export async function anotarAviso(
  ajustes: AjustesDeAvisos,
  aviso: { kind: TipoDeAviso; eventKey: string; conversationId: string; contactName: string | null; motivo: string },
  locale: Locale
): Promise<number> {
  if (!ajustes.phones.length) return 0;
  const org = ajustes.organizationId;
  const extracto = ajustes.includeExcerpt ? await ultimoTexto(org, aviso.conversationId) : null;
  const params = [
    limpiarParametro(aviso.motivo),
    describirCliente(locale, aviso.contactName, extracto),
    enlaceDe(aviso.conversationId),
  ];
  const filas = await getDb()
    .insert(schema.teamAlert)
    .values(
      ajustes.phones.map((phone) => ({
        id: newId("teamAlert"),
        organizationId: org,
        conversationId: aviso.conversationId,
        kind: aviso.kind,
        eventKey: aviso.eventKey,
        phone,
        params,
      }))
    )
    .onConflictDoNothing()
    .returning({ id: schema.teamAlert.id });
  return filas.length;
}

/**
 * Una cita que hizo o movió el agente. La llama la agenda después de guardar:
 * nunca lanza, porque un aviso perdido no puede costar la cita.
 */
export async function avisarCita(
  cita: Pick<typeof schema.booking.$inferSelect, "id" | "organizationId" | "conversationId" | "contactId" | "isTest" | "scheduledAt" | "updatedAt">,
  kind: "cita_nueva" | "cita_movida",
  cuando: string
): Promise<void> {
  if (!avisosEquipoEnabled() || cita.isTest || !cita.conversationId) return;
  try {
    const org = cita.organizationId;
    const ajustes = await leerAjustes(org);
    if (!ajustes?.enabled || !ajustes.onBooking) return;
    const c = schema.contact;
    const [contacto] = cita.contactId
      ? await getDb().select({ name: c.name }).from(c).where(scoped(c.organizationId, org, eq(c.id, cita.contactId))).limit(1)
      : [];
    const locale = await idiomaDe(org);
    await anotarAviso(
      ajustes,
      {
        kind,
        eventKey: `cita:${cita.id}:${kind}:${cita.updatedAt.getTime()}`,
        conversationId: cita.conversationId,
        contactName: contacto?.name ?? null,
        motivo: motivo(locale, kind, { cuando }),
      },
      locale
    );
  } catch (err) {
    console.warn(`[avisos-equipo] no se anotó la cita ${cita.id}: ${(err as Error).message}`);
  }
}

/** Meta aceptó el aviso y después no pudo entregarlo (webhook `failed`). */
export async function anotarAvisoRechazado(organizationId: string, waMessageId: string, error: string): Promise<void> {
  if (!avisosEquipoEnabled()) return;
  const t = schema.teamAlert;
  await getDb()
    .update(t)
    .set({ status: "fallido", lastError: error, updatedAt: new Date() })
    .where(scoped(t.organizationId, organizationId, and(eq(t.waMessageId, waMessageId), inArray(t.status, ["enviando", "enviado"]))));
}
