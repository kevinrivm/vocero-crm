import { conSesion } from "@/server/http/compartido";
import { z } from "zod";
import { apiError, parseBody } from "@/lib/api";
import { getDb, schema } from "@/lib/db";
import { scoped } from "@/lib/db/tenant";
import { estadoIaDe, mensajeDeEstado } from "@/lib/ai/provider";
import {
  CLAVES_HERRAMIENTA,
  herramientasEfectivas,
  rolDe,
  type ClaveHerramienta,
} from "@/lib/agent-roles";
import { CLAVES_SECTOR, sectorDe, type ClaveSector } from "@/lib/agent-sectores";
import { agendaEnabled } from "@/server/agenda/flag";
import { leerConfigDespacho, urlSaludCerebro } from "@/server/brains/config";
import { getBrainHealth } from "@/server/bot/status";
import { HORAS_REACTIVACION_MAX } from "@/server/inbox/reactivacion";


export const GET = conSesion(async (session) => {
  const db = getDb();
  const rows = await db
    .select()
    .from(schema.agentProfile)
    .where(scoped(schema.agentProfile.organizationId, session.organizationId))
    .limit(1);
  const p = rows[0];
  if (!p) return apiError(404, "not_found", "Perfil del agente no encontrado");
  const estado = await estadoIaDe(session.organizationId);
  return Response.json({
    profile: {
      enabled: p.enabled,
      name: p.name,
      tone: p.tone,
      instructions: p.instructions,
      escalationRules: p.escalationRules,
      greeting: p.greeting,
      // 076 — Tras cuántas horas sin que el equipo escriba vuelve la IA sola.
      reactivateAfterHours: p.reactivateAfterHours,
      // 034
      role: rolDe(p.role).clave,
      // 067 — La clave efectiva: sin elegir, o una que ya no exista, es General.
      sector: sectorDe(p.sector).clave,
      tools: herramientasEfectivas(p.tools),
    },
    // 034 — Sin la bandera, la pantalla no ofrece agendar ni reprogramar.
    agendaEnabled: agendaEnabled(),
    aiConfigured: estado.activa,
    // Por qué no (sin configurar, llave rechazada, sin saldo): la pantalla
    // Agente lo dice con el enlace a Ajustes → IA.
    aiMensaje: mensajeDeEstado(estado),
  });
});

const putSchema = z.object({
  enabled: z.boolean().optional(),
  name: z.string().trim().min(1).max(60).optional(),
  tone: z.string().max(500).nullable().optional(),
  instructions: z.string().max(8000).nullable().optional(),
  escalationRules: z.string().max(4000).nullable().optional(),
  greeting: z.string().max(1000).nullable().optional(),
  /**
   * 076 — La IA vuelve sola a una conversación en pausa cuando el cliente
   * escribe y el equipo lleva estas horas sin escribirle. null = nunca.
   */
  reactivateAfterHours: z
    .number({ message: "Las horas deben ser un número entero" })
    .int("Las horas deben ser un número entero")
    .min(1, "Las horas deben ser al menos 1 (o vacío para nunca)")
    .max(HORAS_REACTIVACION_MAX, `Las horas no pueden pasar de ${HORAS_REACTIVACION_MAX} (30 días)`)
    .nullable()
    .optional(),
  // 067 — Solo claves del catálogo de sectores; las reglas no son editables.
  sector: z.enum(CLAVES_SECTOR as [ClaveSector, ...ClaveSector[]]).optional(),
  // 034 — Solo claves del catálogo; `escalar` se guarda siempre.
  tools: z
    .array(z.enum(CLAVES_HERRAMIENTA as [ClaveHerramienta, ...ClaveHerramienta[]]))
    .max(CLAVES_HERRAMIENTA.length)
    .optional(),
});

export const PUT = conSesion(async (session, req: Request) => {
  const body = await parseBody(req, putSchema);
  if (!body.ok) return body.response;

  // 036 — El interruptor decide si el CRM le despacha al cerebro. Encenderlo
  // sin un cerebro que conteste dejaría a los clientes sin respuesta creyendo
  // que la tienen; apagarlo siempre se puede.
  if (body.data.enabled === true) {
    const problema = await problemaDelCerebro();
    if (problema) return apiError(409, "sin_cerebro", problema);
  }

  const db = getDb();
  const { tools, ...resto } = body.data;
  const updated = await db
    .update(schema.agentProfile)
    .set({
      ...resto,
      ...(tools ? { tools: herramientasEfectivas(tools) } : {}),
      updatedAt: new Date(),
    })
    .where(scoped(schema.agentProfile.organizationId, session.organizationId))
    .returning();
  if (!updated[0]) return apiError(404, "not_found", "Perfil no encontrado");
  return Response.json({ ok: true });
});

/** Por qué no se puede encender el agente, o `null` si hay cerebro sano. */
async function problemaDelCerebro(): Promise<string | null> {
  const despacho = leerConfigDespacho();
  if (!despacho.active) {
    return despacho.problem === "sin_llave"
      ? "Falta BOT_API_KEY: sin ella el CRM no puede despacharle a tu agente."
      : despacho.problem === "url"
        ? "BRAIN_DISPATCH_URL no es una dirección válida."
        : "No hay un agente conectado. Conéctalo (BRAIN_DISPATCH_URL) y vuelve a encenderlo.";
  }
  const salud = await getBrainHealth(urlSaludCerebro() ?? undefined);
  if (salud && !salud.reachable) {
    return `Tu agente (${despacho.host}) no contesta. Revisa que esté corriendo y vuelve a intentar.`;
  }
  return null;
}
