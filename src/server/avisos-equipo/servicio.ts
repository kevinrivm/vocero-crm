import { desc, eq } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { newId } from "@/lib/db/ids";
import { scoped } from "@/lib/db/tenant";
import { countVariables } from "@/lib/templates";
import { agendaEnabled } from "@/server/agenda/flag";
import { createTemplate, serializeTemplate } from "@/server/whatsapp/templates";
import { mandarPlantilla, plantillaLista } from "./motor";
import { enlaceDe, idiomaDe, leerAjustes } from "./registro";
import { describirCliente, enmascarar, motivo, NOMBRE_PLANTILLA, PLANTILLA, VARIABLES_DEL_AVISO } from "./textos";

/** 086 — Lo que llama Ajustes → Avisos. */

export class AvisosError extends Error {
  constructor(
    readonly code: "sin_numeros" | "plantilla_no_lista",
    readonly status: number,
    message: string
  ) {
    super(message);
    this.name = "AvisosError";
  }
}

export type CambioDeAjustes = {
  enabled: boolean;
  phones: string[];
  templateId: string | null;
  onHandoff: boolean;
  onWaiting: boolean;
  onBooking: boolean;
  includeExcerpt: boolean;
};

export async function vistaDeAjustes(organizationId: string) {
  const [ajustes, filas, plantillas] = await Promise.all([
    leerAjustes(organizationId),
    getDb()
      .select()
      .from(schema.teamAlert)
      .where(scoped(schema.teamAlert.organizationId, organizationId))
      .orderBy(desc(schema.teamAlert.createdAt))
      .limit(10),
    getDb().select().from(schema.template).where(scoped(schema.template.organizationId, organizationId)),
  ]);
  return {
    agenda: agendaEnabled(),
    settings: {
      enabled: ajustes?.enabled ?? false,
      phones: ajustes?.phones ?? [],
      templateId: ajustes?.templateId ?? null,
      onHandoff: ajustes?.onHandoff ?? true,
      onWaiting: ajustes?.onWaiting ?? true,
      onBooking: ajustes?.onBooking ?? true,
      includeExcerpt: ajustes?.includeExcerpt ?? false,
    },
    templates: plantillas.filter((t) => countVariables(t.body) === VARIABLES_DEL_AVISO).map(serializeTemplate),
    recent: filas.map((f) => ({
      id: f.id,
      reason: f.params[0] ?? "",
      phone: enmascarar(f.phone),
      status: f.status,
      error: f.lastError,
      at: (f.sentAt ?? f.createdAt).toISOString(),
      conversationId: f.conversationId,
    })),
  };
}

export async function guardarAjustes(organizationId: string, cambio: CambioDeAjustes): Promise<void> {
  if (cambio.enabled) await exigirListo(organizationId, cambio.phones, cambio.templateId);
  const antes = await leerAjustes(organizationId);
  const ahora = new Date();
  const valores = {
    ...cambio,
    enabledAt: cambio.enabled ? (antes?.enabled ? antes.enabledAt : ahora) : null,
    updatedAt: ahora,
  };
  await getDb()
    .insert(schema.teamAlertSettings)
    .values({ id: newId("teamAlertSettings"), organizationId, ...valores })
    .onConflictDoUpdate({ target: schema.teamAlertSettings.organizationId, set: valores });
}

async function exigirListo(organizationId: string, phones: string[], templateId: string | null) {
  if (!phones.length) throw new AvisosError("sin_numeros", 422, "Agrega al menos un número");
  const plantilla = await plantillaLista(organizationId, templateId);
  if (!plantilla) {
    throw new AvisosError("plantilla_no_lista", 409, "Elige una plantilla aprobada por Meta con tres variables");
  }
  return plantilla;
}

/** Crea la plantilla de los avisos en Meta y la deja elegida. */
export async function crearPlantilla(organizationId: string) {
  const p = PLANTILLA[await idiomaDe(organizationId)];
  const fila = await createTemplate(organizationId, { name: NOMBRE_PLANTILLA, category: "UTILITY", ...p });
  const elegida = { templateId: fila.id, updatedAt: new Date() };
  await getDb()
    .insert(schema.teamAlertSettings)
    .values({ id: newId("teamAlertSettings"), organizationId, ...elegida })
    .onConflictDoUpdate({ target: schema.teamAlertSettings.organizationId, set: elegida });
  return serializeTemplate(fila);
}

/** Un aviso de prueba a cada número GUARDADO. Dice cuáles fallaron y por qué. */
export async function mandarPrueba(organizationId: string) {
  const ajustes = await leerAjustes(organizationId);
  const plantilla = await exigirListo(organizationId, ajustes?.phones ?? [], ajustes?.templateId ?? null);
  const locale = await idiomaDe(organizationId);
  const [conv] = await getDb()
    .select({ id: schema.conversation.id })
    .from(schema.conversation)
    .where(scoped(schema.conversation.organizationId, organizationId, eq(schema.conversation.isTest, false)))
    .orderBy(desc(schema.conversation.lastMessageAt))
    .limit(1);
  const params = [
    motivo(locale, "prueba"),
    describirCliente(locale, PLANTILLA[locale].examples[1]!),
    conv ? enlaceDe(conv.id) : enlaceDe("").replace("?conversation=", ""),
  ];
  const resultados = [];
  for (const phone of ajustes!.phones) {
    try {
      await mandarPlantilla(organizationId, plantilla, phone, params);
      resultados.push({ phone: enmascarar(phone), ok: true, error: null });
    } catch (err) {
      resultados.push({ phone: enmascarar(phone), ok: false, error: (err as Error).message });
    }
  }
  return resultados;
}
