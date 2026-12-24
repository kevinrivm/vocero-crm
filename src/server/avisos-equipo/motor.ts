import { and, asc, eq, gt, gte, inArray, isNotNull, isNull, lte, notInArray, or, sql } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { scoped } from "@/lib/db/tenant";
import { UMBRAL_AVISO_MIN } from "@/lib/esperando";
import { callGraphSend, SendError } from "@/server/inbox/send";
import { aFecha, esperaConVentana, esperaDesdeSql } from "@/server/inbox/esperando";
import { getCredentialsByOrg } from "@/server/whatsapp/credentials";
import { countVariables } from "@/lib/templates";
import { avisosEquipoEnabled } from "./flag";
import { anotarAviso, idiomaDe, type AjustesDeAvisos } from "./registro";
import { motivo, VARIABLES_DEL_AVISO } from "./textos";

/**
 * 086 — El motor: cada minuto busca a quién hay que atender y manda los avisos
 * pendientes. Nunca lanza: lo que falla se anota en su fila y se sigue.
 */

/** Más viejo que esto ya no se avisa: el servidor estuvo apagado. */
const CADUCA_MS = 2 * 3_600_000;
const ATASCADO_MS = 10 * 60_000;
const MAX_INTENTOS = 3;
const TOPE_POR_VUELTA = 50;
/** Freno de gasto: cada aviso es una plantilla que se cobra. */
export const TOPE_DIARIO_POR_NUMERO = 50;

export type VueltaDeAvisos = { anotados: number; enviados: number; fallidos: number; omitidos: number };

export async function runAvisosEquipo(now: Date = new Date()): Promise<VueltaDeAvisos> {
  const res: VueltaDeAvisos = { anotados: 0, enviados: 0, fallidos: 0, omitidos: 0 };
  if (!avisosEquipoEnabled()) return res;
  const t = schema.teamAlertSettings;
  try {
    await cerrarAtascados(now);
    const encendidas = await getDb().select().from(t).where(eq(t.enabled, true));
    for (const ajustes of encendidas) {
      try {
        res.anotados += await detectar(ajustes, now);
        await enviarPendientes(ajustes, now, res);
      } catch (err) {
        console.warn(`[avisos-equipo] vuelta de ${ajustes.organizationId}: ${(err as Error).message}`);
      }
    }
  } catch (err) {
    console.warn(`[avisos-equipo] vuelta fallida: ${(err as Error).message}`);
  }
  return res;
}

/** El proceso murió a medio envío: no se sabe si salió, y repetirlo se cobra. */
async function cerrarAtascados(now: Date) {
  const a = schema.teamAlert;
  await getDb()
    .update(a)
    .set({ status: "incierto", lastError: "interrumpido", updatedAt: now })
    .where(and(eq(a.status, "enviando"), lte(a.updatedAt, new Date(now.getTime() - ATASCADO_MS))));
}

async function detectar(ajustes: AjustesDeAvisos, now: Date): Promise<number> {
  if (!ajustes.phones.length || (!ajustes.onHandoff && !ajustes.onWaiting)) return 0;
  const org = ajustes.organizationId;
  const desde = new Date(Math.max(now.getTime() - CADUCA_MS, ajustes.enabledAt?.getTime() ?? 0));
  const c = schema.conversation;
  const ct = schema.contact;
  const locale = await idiomaDe(org);
  const yaAvisado = await hechosAvisados(org, desde);
  let anotados = 0;

  if (ajustes.onHandoff) {
    const traspasos = await getDb()
      .select({ id: c.id, at: c.handoffAt, reason: c.handoffReason, name: ct.name })
      .from(c)
      .innerJoin(ct, eq(c.contactId, ct.id))
      .where(
        scoped(
          c.organizationId,
          org,
          and(
            eq(c.isTest, false),
            isNotNull(c.handoffAt),
            gte(c.handoffAt, desde),
            lte(c.handoffAt, now),
            // `manual_reply`: la tomó alguien del equipo. No hay nada que avisar.
            or(isNull(c.handoffReason), notInArray(c.handoffReason, ["manual_reply"])),
            or(isNull(c.lastTeamOutAt), gt(c.handoffAt, c.lastTeamOutAt))
          )
        )
      )
      .orderBy(asc(c.handoffAt));
    for (const t of traspasos) {
      const eventKey = `traspaso:${t.id}:${t.at!.getTime()}`;
      if (yaAvisado.has(eventKey)) continue;
      anotados += await anotarAviso(
        ajustes,
        {
          kind: "traspaso",
          eventKey,
          conversationId: t.id,
          contactName: t.name,
          motivo: motivo(locale, t.reason ?? "otro"),
        },
        locale
      );
    }
  }

  if (ajustes.onWaiting) {
    const candidatas = await getDb()
      .select({ id: c.id, channel: c.channel, lastInboundAt: c.lastInboundAt, name: ct.name, desde: esperaDesdeSql({ ahora: now }) })
      .from(c)
      .innerJoin(ct, eq(c.contactId, ct.id))
      .where(
        scoped(
          c.organizationId,
          org,
          and(
            eq(c.isTest, false),
            gte(c.lastInboundAt, desde),
            or(isNotNull(c.handoffAt), eq(c.aiEnabled, false)),
            or(isNull(c.lastTeamOutAt), gt(c.lastInboundAt, c.lastTeamOutAt))
          )
        )
      )
      .orderBy(asc(c.lastInboundAt));
    for (const f of candidatas) {
      const espera = esperaConVentana(f, aFecha(f.desde), { ahora: now });
      if (!espera) continue;
      const inicio = Date.parse(espera.desde);
      if (inicio < desde.getTime() || now.getTime() - inicio < UMBRAL_AVISO_MIN * 60_000) continue;
      const eventKey = `espera:${f.id}:${inicio}`;
      if (yaAvisado.has(eventKey)) continue;
      anotados += await anotarAviso(
        ajustes,
        {
          kind: "espera",
          eventKey,
          conversationId: f.id,
          contactName: f.name,
          motivo: motivo(locale, "espera", { min: Math.floor((now.getTime() - inicio) / 60_000) }),
        },
        locale
      );
    }
  }
  return anotados;
}

/**
 * Lo ya avisado desde `desde`. Sin esto cada vuelta reintentaría anotar los
 * mismos hechos, y un número agregado después recibiría los anteriores.
 */
async function hechosAvisados(org: string, desde: Date): Promise<Set<string>> {
  const a = schema.teamAlert;
  const filas = await getDb()
    .selectDistinct({ eventKey: a.eventKey })
    .from(a)
    .where(scoped(a.organizationId, org, gte(a.createdAt, desde)));
  return new Set(filas.map((f) => f.eventKey));
}

export type PlantillaDeAviso = { name: string; language: string };

/** La plantilla elegida, si hoy sirve para avisar. */
export async function plantillaLista(organizationId: string, templateId: string | null): Promise<PlantillaDeAviso | null> {
  if (!templateId) return null;
  const t = schema.template;
  const [fila] = await getDb().select().from(t).where(scoped(t.organizationId, organizationId, eq(t.id, templateId))).limit(1);
  if (!fila || fila.status !== "approved" || countVariables(fila.body) !== VARIABLES_DEL_AVISO) return null;
  return { name: fila.name, language: fila.language };
}

/** Va directo a Meta: no crea contacto ni conversación con el equipo. */
export async function mandarPlantilla(
  organizationId: string,
  plantilla: PlantillaDeAviso,
  phone: string,
  params: string[]
): Promise<string> {
  const creds = await getCredentialsByOrg(organizationId);
  if (!creds) throw new SendError("not_connected", "Sin número de WhatsApp conectado");
  if (creds.status === "reconnect_required") throw new SendError("reconnect_required", "Reconecta el número");
  return callGraphSend(creds, {
    messaging_product: "whatsapp",
    to: phone,
    type: "template",
    template: {
      name: plantilla.name,
      language: { code: plantilla.language },
      components: [{ type: "body", parameters: params.map((text) => ({ type: "text", text })) }],
    },
  });
}

async function enviarPendientes(ajustes: AjustesDeAvisos, now: Date, res: VueltaDeAvisos) {
  const org = ajustes.organizationId;
  const db = getDb();
  const a = schema.teamAlert;
  const pendientes = await db
    .select()
    .from(a)
    .where(scoped(a.organizationId, org, eq(a.status, "pendiente")))
    .orderBy(asc(a.createdAt))
    .limit(TOPE_POR_VUELTA);
  if (!pendientes.length) return;
  const plantilla = await plantillaLista(org, ajustes.templateId);

  for (const p of pendientes) {
    const cerrar = (status: "omitido" | "fallido", lastError: string) =>
      db.update(a).set({ status, lastError, updatedAt: new Date() }).where(and(eq(a.id, p.id), eq(a.status, "pendiente")));
    if (now.getTime() - p.createdAt.getTime() > CADUCA_MS || !ajustes.phones.includes(p.phone)) {
      await cerrar("omitido", "caducado");
      res.omitidos++;
      continue;
    }
    // Sin plantilla aprobada se espera: Meta puede aprobarla en minutos.
    if (!plantilla) continue;
    if ((await enviadosHoy(org, p.phone, now)) >= TOPE_DIARIO_POR_NUMERO) {
      await cerrar("omitido", "tope_diario");
      res.omitidos++;
      continue;
    }
    // Reclamar antes de enviar: con dos procesos, solo uno se lo lleva.
    const mia = await db
      .update(a)
      .set({ status: "enviando", attempts: p.attempts + 1, updatedAt: new Date() })
      .where(and(eq(a.id, p.id), eq(a.status, "pendiente")))
      .returning({ id: a.id });
    if (!mia.length) continue;
    try {
      const waMessageId = await mandarPlantilla(org, plantilla, p.phone, p.params);
      await db.update(a).set({ status: "enviado", waMessageId, lastError: null, sentAt: new Date(), updatedAt: new Date() }).where(eq(a.id, p.id));
      res.enviados++;
    } catch (err) {
      const reintentar = err instanceof SendError && err.code === "meta_unavailable" && p.attempts + 1 < MAX_INTENTOS;
      await db
        .update(a)
        .set({ status: reintentar ? "pendiente" : "fallido", lastError: (err as Error).message.slice(0, 300), updatedAt: new Date() })
        .where(eq(a.id, p.id));
      if (!reintentar) res.fallidos++;
    }
  }
}

async function enviadosHoy(org: string, phone: string, now: Date): Promise<number> {
  const a = schema.teamAlert;
  const [fila] = await getDb()
    .select({ n: sql<number>`count(*)::int` })
    .from(a)
    .where(
      scoped(
        a.organizationId,
        org,
        and(eq(a.phone, phone), inArray(a.status, ["enviando", "enviado", "incierto"]), gte(a.updatedAt, new Date(now.getTime() - 24 * 3_600_000)))
      )
    );
  return fila?.n ?? 0;
}

const INTERVALO_MS = 60_000;
const barrido = globalThis as unknown as {
  avisosEquipoTimer?: ReturnType<typeof setInterval>;
  avisosEquipoCorriendo?: boolean;
};

/** Cada minuto, con la bandera encendida, una vuelta a la vez por proceso. */
export function startAvisosEquipoWorker(): void {
  if (!avisosEquipoEnabled() || barrido.avisosEquipoTimer) return;
  barrido.avisosEquipoTimer = setInterval(() => {
    if (barrido.avisosEquipoCorriendo) return;
    barrido.avisosEquipoCorriendo = true;
    void runAvisosEquipo().finally(() => {
      barrido.avisosEquipoCorriendo = false;
    });
  }, INTERVALO_MS);
  barrido.avisosEquipoTimer.unref();
}
