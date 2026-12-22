import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lte, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema } from "@/lib/db";
import { newId } from "@/lib/db/ids";
import { scoped } from "@/lib/db/tenant";
import { isAiConfiguredFor } from "@/lib/ai/provider";
import { countVariables } from "@/server/whatsapp/templates";
import { zonedWallClockToUtc } from "@/lib/time/slots";
import { upsertSettings } from "@/server/agenda/settings";
import { aplicarHorario, diasPermitidos, etiquetaLocal } from "./calendario";
import {
  DISPARADORES_CREABLES,
  LIMITES,
  catalogoParaClaude,
  crearAutomatizacion,
  editarAutomatizacion,
  esquemaDeParametros,
  horaDeMinutos,
  mezclarPolitica,
  politicaEntrada,
  type VariableDePlantilla,
} from "./catalogo";
import { cargarMensajes, cargarNegocio } from "./contexto";
import { fechaDeLaBase, filtroDeTraspaso } from "./disparadores/silencio";
import { juzgar, MAX_MENSAJES_JUICIO } from "./juicio";
import {
  avisar,
  cancelarDeLaAutomatizacion,
  enviadosAlContacto,
  esDuplicado,
  marcarOptOut,
} from "./programados";
import { MOTIVOS_LEGIBLES, dentroDeTopes, motivoLegible, motivoParaNoActuar } from "./reglas";

/**
 * 085 — Lo que hacen la API v1, el MCP y la pantalla con las
 * automatizaciones. Una sola implementación: los tres llaman
 * aquí. Todo por `scoped()`; un id de otra organización es un 404.
 */

export class AutomatizacionError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string
  ) {
    super(message);
  }
}

type Automatizacion = typeof schema.automation.$inferSelect;
type Seguimiento = typeof schema.scheduledFollowup.$inferSelect;

/**
 * Tokens típicos de un juicio, para estimar antes de gastar. En tokens y no en
 * dinero: el modelo y su precio los eligió el negocio en Ajustes → IA.
 */
const TOKENS_JUICIO = { entrada: 4000, salida: 150 };

// ─── Lectura ────────────────────────────────────────────────────────────────

async function plantillaDe(organizationId: string, templateId: string | null) {
  if (!templateId) return null;
  const [t] = await getDb()
    .select({ id: schema.template.id, name: schema.template.name, language: schema.template.language, status: schema.template.status, body: schema.template.body })
    .from(schema.template)
    .where(scoped(schema.template.organizationId, organizationId, eq(schema.template.id, templateId)));
  return t ?? null;
}

type Aviso = { ok: boolean; code: string; message: string };

async function readiness(a: Automatizacion, plantilla: Awaited<ReturnType<typeof plantillaDe>>, conLlave: boolean): Promise<Aviso[]> {
  const avisos: Aviso[] = [];
  avisos.push(
    conLlave
      ? { ok: true, code: "llave_ia", message: "El proveedor de IA está activo." }
      : { ok: false, code: "sin_llave_ia", message: "Falta un proveedor de IA activo (Ajustes → IA): la IA no puede leer las conversaciones ni redactar." }
  );
  if (!plantilla) {
    avisos.push({
      ok: false,
      code: "sin_plantilla",
      message: "Sin plantilla: con la ventana de 24 h cerrada no sale nada. Elige una plantilla aprobada.",
    });
  } else if (plantilla.status !== "approved") {
    avisos.push({ ok: false, code: "plantilla_no_aprobada", message: `La plantilla ${plantilla.name} está «${plantilla.status}» en Meta.` });
  } else if (countVariables(plantilla.body) !== (a.templateVars as unknown[]).length) {
    avisos.push({
      ok: false,
      code: "template_vars_no_cuadran",
      message: `La plantilla ${plantilla.name} tiene ${countVariables(plantilla.body)} variables y templateVars trae ${(a.templateVars as unknown[]).length}.`,
    });
  } else {
    avisos.push({ ok: true, code: "plantilla", message: `Con la ventana cerrada sale la plantilla ${plantilla.name}.` });
  }
  avisos.push(
    a.fallbackText
      ? { ok: true, code: "respaldo", message: "Tiene texto de respaldo si la IA no puede redactar." }
      : { ok: false, code: "sin_respaldo", message: "Sin texto de respaldo: si la IA falla con la ventana abierta, no sale nada." }
  );
  return avisos;
}

async function estadisticas(organizationId: string, automationIds: string[]) {
  if (!automationIds.length) return new Map<string, { programados: number; enviados7d: number; descartados7d: number }>();
  const sf = schema.scheduledFollowup;
  // Texto ISO: en un `sql` crudo, postgres-js no acepta un Date como parámetro.
  const semana = new Date(Date.now() - 7 * 86_400_000).toISOString();
  const filas = await getDb()
    .select({
      automationId: sf.automationId,
      programados: sql<number>`count(*) filter (where ${sf.status} = 'programado')`.mapWith(Number),
      enviados7d: sql<number>`count(*) filter (where ${sf.status} = 'enviado' and ${sf.sentAt} > ${semana})`.mapWith(Number),
      descartados7d: sql<number>`count(*) filter (where ${sf.status} = 'descartado' and ${sf.createdAt} > ${semana})`.mapWith(Number),
    })
    .from(sf)
    .where(scoped(sf.organizationId, organizationId, inArray(sf.automationId, automationIds)))
    .groupBy(sf.automationId);
  return new Map(filas.map((f) => [f.automationId, f]));
}

async function serializar(organizationId: string, filas: Automatizacion[]) {
  const stats = await estadisticas(organizationId, filas.map((a) => a.id));
  const conLlave = await isAiConfiguredFor(organizationId);
  return Promise.all(
    filas.map(async (a) => {
      const plantilla = await plantillaDe(organizationId, a.templateId);
      return {
        id: a.id,
        name: a.name,
        trigger: a.trigger,
        triggerParams: a.triggerParams,
        objective: a.objective,
        instructions: a.instructions,
        timing: a.timing,
        maxDaysAhead: a.maxDaysAhead,
        template: plantilla ? { id: plantilla.id, name: plantilla.name, language: plantilla.language, status: plantilla.status } : null,
        templateVars: a.templateVars,
        fallbackText: a.fallbackText,
        conTraspaso: a.conTraspasoHoras === null ? null : { horasSinEquipo: a.conTraspasoHoras },
        enabled: a.enabled,
        enabledAt: a.enabledAt?.toISOString() ?? null,
        origin: a.origin,
        createdAt: a.createdAt.toISOString(),
        updatedAt: a.updatedAt.toISOString(),
        stats: stats.get(a.id) ?? { programados: 0, enviados7d: 0, descartados7d: 0 },
        readiness: await readiness(a, plantilla, conLlave),
      };
    })
  );
}

export async function listarAutomatizaciones(organizationId: string) {
  const filas = await getDb()
    .select()
    .from(schema.automation)
    .where(scoped(schema.automation.organizationId, organizationId))
    .orderBy(asc(schema.automation.createdAt));
  return serializar(organizationId, filas);
}

async function laAutomatizacion(organizationId: string, id: string): Promise<Automatizacion> {
  const [a] = await getDb()
    .select()
    .from(schema.automation)
    .where(scoped(schema.automation.organizationId, organizationId, eq(schema.automation.id, id)));
  if (!a) throw new AutomatizacionError(404, "not_found", "Automatización no encontrada");
  return a;
}

export async function leerAutomatizacion(organizationId: string, id: string) {
  const [s] = await serializar(organizationId, [await laAutomatizacion(organizationId, id)]);
  return s!;
}

// ─── Escritura ──────────────────────────────────────────────────────────────

function invalido(err: z.ZodError): AutomatizacionError {
  const i = err.issues[0];
  return new AutomatizacionError(422, "invalid_input", `${i?.path.join(".") || "cuerpo"}: ${i?.message ?? "inválido"}`);
}

async function validarPlantilla(organizationId: string, templateId: string | null | undefined, vars: readonly VariableDePlantilla[]) {
  if (!templateId) return;
  const t = await plantillaDe(organizationId, templateId);
  if (!t) throw new AutomatizacionError(422, "template_not_found", "Esa plantilla no existe en este negocio.");
  const n = countVariables(t.body);
  if (n !== vars.length) {
    throw new AutomatizacionError(
      422,
      "template_vars_no_cuadran",
      `La plantilla ${t.name} tiene ${n} variables ({{1}}…{{${n}}}); templateVars debe traer ${n} entradas, una por cada una, en orden.`
    );
  }
}

function validarParametros(trigger: Automatizacion["trigger"], params: unknown) {
  const esquema = esquemaDeParametros(trigger);
  if (!esquema) throw new AutomatizacionError(422, "trigger_no_disponible", `El disparador «${trigger}» todavía no está disponible.`);
  const r = esquema.safeParse(params ?? {});
  if (!r.success) throw invalido(r.error);
  return r.data as Record<string, unknown>;
}

export async function crearNueva(organizationId: string, cuerpo: unknown, quien: string) {
  const r = crearAutomatizacion.safeParse(cuerpo);
  if (!r.success) throw invalido(r.error);
  const d = r.data;
  if (!DISPARADORES_CREABLES.includes(d.trigger)) {
    throw new AutomatizacionError(
      422,
      "trigger_no_disponible",
      d.trigger === "manual"
        ? "Los seguimientos sueltos se programan con POST /followups, no con una automatización."
        : `El disparador «${d.trigger}» todavía no está disponible (get_automation_catalog dice cuáles sí).`
    );
  }
  if (d.trigger === "silencio" && d.timing !== "ia") {
    throw new AutomatizacionError(422, "timing_no_disponible", "Con el disparador silencio, la IA decide el día (timing = ia).");
  }
  const params = validarParametros(d.trigger, d.triggerParams);
  await validarPlantilla(organizationId, d.templateId, d.templateVars);
  const id = newId("automation");
  try {
    await getDb()
      .insert(schema.automation)
      .values({
        id,
        organizationId,
        name: d.name,
        trigger: d.trigger,
        triggerParams: params,
        objective: d.objective,
        instructions: d.instructions,
        timing: d.timing,
        maxDaysAhead: d.maxDaysAhead,
        templateId: d.templateId ?? null,
        templateVars: d.templateVars,
        fallbackText: d.fallbackText,
        conTraspasoHoras: d.conTraspaso?.horasSinEquipo ?? null,
        enabled: false,
        createdBy: quien,
      });
  } catch (err) {
    if (esDuplicado(err)) throw new AutomatizacionError(409, "nombre_repetido", "Ya hay una automatización con ese nombre.");
    throw err;
  }
  return leerAutomatizacion(organizationId, id);
}

/**
 * `soloApagada`: por la API y el MCP, una encendida no se cambia. Lo que diga
 * le llega a clientes reales, y eso lo aprueba quien la enciende.
 */
export async function editar(organizationId: string, id: string, cuerpo: unknown, opts: { soloApagada?: boolean } = {}) {
  const r = editarAutomatizacion.safeParse(cuerpo);
  if (!r.success) throw invalido(r.error);
  const a = await laAutomatizacion(organizationId, id);
  if (opts.soloApagada && a.enabled) {
    throw new AutomatizacionError(
      409,
      "esta_encendida",
      "Está encendida y le escribe a clientes reales: apágala, haz el cambio, y que el dueño la vuelva a encender en Agente → Automatizaciones."
    );
  }
  const d = r.data;
  if (a.origin === "fabrica" && d.name !== undefined && d.name !== a.name) {
    throw new AutomatizacionError(409, "es_de_fabrica", "Esta automatización es de fábrica: su nombre no cambia.");
  }
  if (d.timing !== undefined && a.trigger === "silencio" && d.timing !== "ia") {
    throw new AutomatizacionError(422, "timing_no_disponible", "Con el disparador silencio, la IA decide el día (timing = ia).");
  }
  const params = d.triggerParams !== undefined ? validarParametros(a.trigger, d.triggerParams) : undefined;
  const templateId = d.templateId !== undefined ? d.templateId ?? null : a.templateId;
  const templateVars = d.templateVars ?? (a.templateVars as VariableDePlantilla[]);
  if (d.templateId !== undefined || d.templateVars !== undefined) await validarPlantilla(organizationId, templateId, templateVars);
  try {
    await getDb()
      .update(schema.automation)
      .set({
        ...(d.name !== undefined ? { name: d.name } : {}),
        ...(d.objective !== undefined ? { objective: d.objective } : {}),
        ...(d.instructions !== undefined ? { instructions: d.instructions } : {}),
        ...(d.timing !== undefined ? { timing: d.timing } : {}),
        ...(d.maxDaysAhead !== undefined ? { maxDaysAhead: d.maxDaysAhead } : {}),
        ...(d.fallbackText !== undefined ? { fallbackText: d.fallbackText } : {}),
        ...(d.conTraspaso !== undefined ? { conTraspasoHoras: d.conTraspaso?.horasSinEquipo ?? null } : {}),
        ...(params !== undefined ? { triggerParams: params } : {}),
        templateId,
        templateVars,
        updatedAt: new Date(),
      })
      .where(scoped(schema.automation.organizationId, organizationId, eq(schema.automation.id, id)));
  } catch (err) {
    if (esDuplicado(err)) throw new AutomatizacionError(409, "nombre_repetido", "Ya hay una automatización con ese nombre.");
    throw err;
  }
  return leerAutomatizacion(organizationId, id);
}

export async function borrar(organizationId: string, id: string) {
  const a = await laAutomatizacion(organizationId, id);
  if (a.origin === "fabrica") throw new AutomatizacionError(409, "es_de_fabrica", "Esta automatización es de fábrica: se puede apagar, no borrar.");
  await getDb().delete(schema.automation).where(scoped(schema.automation.organizationId, organizationId, eq(schema.automation.id, id)));
  return { deleted: true, id };
}

const sinZona = () =>
  new AutomatizacionError(
    409,
    "sin_zona_horaria",
    "Falta confirmar la zona horaria del negocio, para no escribirle a nadie de madrugada. Un administrador la elige en Agente → Automatizaciones → Cambiar horario."
  );

export async function encender(organizationId: string, id: string, quien: string) {
  const a = await laAutomatizacion(organizationId, id);
  if (!(await isAiConfiguredFor(organizationId))) {
    throw new AutomatizacionError(
      409,
      "sin_llave_ia",
      "Falta un proveedor de IA activo: sin él la IA no puede leer las conversaciones ni redactar. Se configura en Ajustes → IA."
    );
  }
  if (!(await cargarNegocio(organizationId)).zonaConfirmada) throw sinZona();
  if (!a.enabled) {
    await getDb()
      .update(schema.automation)
      .set({ enabled: true, enabledAt: new Date(), enabledBy: quien, updatedAt: new Date() })
      .where(scoped(schema.automation.organizationId, organizationId, eq(schema.automation.id, id)));
  }
  return leerAutomatizacion(organizationId, id);
}

export async function apagar(organizationId: string, id: string, cuerpo: unknown, quien: string) {
  await laAutomatizacion(organizationId, id);
  const r = z.object({ cancelScheduled: z.boolean().optional() }).nullish().safeParse(cuerpo);
  if (!r.success) throw invalido(r.error);
  await getDb()
    .update(schema.automation)
    .set({ enabled: false, updatedAt: new Date() })
    .where(scoped(schema.automation.organizationId, organizationId, eq(schema.automation.id, id)));
  const cancelados = r.data?.cancelScheduled ? await cancelarDeLaAutomatizacion(organizationId, id, "automatizacion_apagada", quien) : 0;
  return { ...(await leerAutomatizacion(organizationId, id)), cancelled: cancelados };
}

// ─── Política y catálogo ────────────────────────────────────────────────────

export async function catalogo(organizationId: string) {
  const negocio = await cargarNegocio(organizationId);
  const zona = { timezone: negocio.zona, timezoneConfirmed: negocio.zonaConfirmada };
  return { ...catalogoParaClaude(negocio.politica, zona), timezone: negocio.zona };
}

export async function cambiarPolitica(organizationId: string, cuerpo: unknown) {
  const r = politicaEntrada.safeParse(cuerpo);
  if (!r.success) throw invalido(r.error);
  const antes = await cargarNegocio(organizationId);
  const m = mezclarPolitica(antes.politica, r.data);
  if (!m.ok) throw new AutomatizacionError(422, "invalid_policy", m.mensaje);
  const guardada = await getDb()
    .update(schema.agentProfile)
    .set({
      followupHoursStart: m.politica.inicio,
      followupHoursEnd: m.politica.fin,
      followupDays: m.politica.dias,
      followupMaxPerDay: m.politica.topeDia,
      followupMaxPerWeek: m.politica.topeSemana,
      updatedAt: new Date(),
    })
    .where(scoped(schema.agentProfile.organizationId, organizationId))
    .returning({ id: schema.agentProfile.id });
  if (!guardada.length) throw new AutomatizacionError(404, "not_found", "Perfil del agente no encontrado");
  // La zona es una sola para todo el negocio (agenda, Resultados y esto).
  const { timezone } = r.data;
  if (timezone && !(antes.zonaConfirmada && antes.zona === timezone)) await upsertSettings(organizationId, { timezone });
  return {
    hoursStart: horaDeMinutos(m.politica.inicio),
    hoursEnd: horaDeMinutos(m.politica.fin),
    days: m.politica.dias,
    maxPerDay: m.politica.topeDia,
    maxPerWeek: m.politica.topeSemana,
    timezone: timezone ?? antes.zona,
    timezoneConfirmed: !!timezone || antes.zonaConfirmada,
  };
}

// ─── Seguimientos ───────────────────────────────────────────────────────────

export async function serializarSeguimientos(organizationId: string, filas: Seguimiento[]) {
  if (!filas.length) return [];
  const { zona } = await cargarNegocio(organizationId);
  const contactos = await getDb()
    .select({ id: schema.contact.id, name: schema.contact.name, phone: schema.contact.phone })
    .from(schema.contact)
    .where(scoped(schema.contact.organizationId, organizationId, inArray(schema.contact.id, [...new Set(filas.map((f) => f.contactId))])));
  const autos = await getDb()
    .select({ id: schema.automation.id, name: schema.automation.name, conTraspasoHoras: schema.automation.conTraspasoHoras })
    .from(schema.automation)
    .where(scoped(schema.automation.organizationId, organizationId, inArray(schema.automation.id, [...new Set(filas.map((f) => f.automationId))])));
  // 085 — Qué seguimientos van en una conversación traspasada.
  const traspasadas = new Set(
    (
      await getDb()
        .select({ id: schema.conversation.id })
        .from(schema.conversation)
        .where(
          scoped(
            schema.conversation.organizationId,
            organizationId,
            inArray(schema.conversation.id, [...new Set(filas.map((f) => f.conversationId))]),
            isNotNull(schema.conversation.handoffAt)
          )
        )
    ).map((c) => c.id)
  );
  const porContacto = new Map(contactos.map((c) => [c.id, c]));
  const porAuto = new Map(autos.map((a) => [a.id, a.name]));
  const horasDe = new Map(autos.map((a) => [a.id, a.conTraspasoHoras]));
  return filas.map((f) => ({
    id: f.id,
    automationId: f.automationId,
    automationName: porAuto.get(f.automationId) ?? null,
    conversationId: f.conversationId,
    contact: porContacto.get(f.contactId) ?? { id: f.contactId, name: null, phone: null },
    status: f.status,
    dueAt: f.dueAt?.toISOString() ?? null,
    dueAtLocal: f.dueAt ? etiquetaLocal(f.dueAt, zona) : null,
    reason: f.reason,
    signal: f.signal,
    signalKind: f.signalKind,
    plannedText: f.plannedText,
    statusReason: f.statusReason,
    statusReasonText: motivoLegible(f.statusReason),
    sentVia: f.sentVia,
    messageId: f.messageId,
    sentAt: f.sentAt?.toISOString() ?? null,
    createdBy: f.createdBy,
    createdAt: f.createdAt.toISOString(),
    ...(traspasadas.has(f.conversationId) && horasDe.get(f.automationId)
      ? { enConversacionDelEquipo: { horas: horasDe.get(f.automationId)! } }
      : {}),
  }));
}

const filtrosSeguimientos = z.object({
  status: z.string().optional(),
  conversationId: z.string().optional(),
  automationId: z.string().optional(),
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

export async function listarSeguimientos(organizationId: string, query: Record<string, string | undefined>) {
  const r = filtrosSeguimientos.safeParse(query);
  if (!r.success) throw invalido(r.error);
  const f = r.data;
  const sf = schema.scheduledFollowup;
  const pedidos = f.status ? f.status.split(",").map((s) => s.trim()).filter(Boolean) : ["programado", "enviando", "enviado", "cancelado", "atencion", "fallido", "incierto"];
  const conocidos = sf.status.enumValues;
  const estados = pedidos.filter((e): e is Seguimiento["status"] => (conocidos as readonly string[]).includes(e));
  if (!estados.length) throw new AutomatizacionError(422, "invalid_input", `status: usa ${conocidos.join(", ")}`);
  const condiciones: SQL[] = [inArray(sf.status, estados)];
  if (f.conversationId) condiciones.push(eq(sf.conversationId, f.conversationId));
  if (f.automationId) condiciones.push(eq(sf.automationId, f.automationId));
  if (f.from) condiciones.push(gte(sf.createdAt, new Date(f.from)));
  if (f.to) condiciones.push(lte(sf.createdAt, new Date(f.to)));
  const filas = await getDb()
    .select()
    .from(sf)
    .where(scoped(sf.organizationId, organizationId, ...condiciones))
    .orderBy(desc(sf.createdAt))
    .limit(f.limit);
  return serializarSeguimientos(organizationId, filas);
}

/** La automatización `manual` del negocio, creada la primera vez. */
async function automatizacionManual(organizationId: string, quien: string): Promise<Automatizacion> {
  const au = schema.automation;
  const [hay] = await getDb().select().from(au).where(scoped(au.organizationId, organizationId, eq(au.trigger, "manual")));
  if (hay) return hay;
  const id = newId("automation");
  const crear = (name: string) => getDb()
    .insert(au)
    .values({
      id,
      organizationId,
      name,
      trigger: "manual",
      triggerParams: {},
      timing: "fijo",
      origin: "fabrica",
      enabled: true,
      enabledAt: new Date(),
      enabledBy: quien,
      createdBy: quien,
    })
    .onConflictDoNothing();
  const leer = async () =>
    (await getDb().select().from(au).where(scoped(au.organizationId, organizationId, eq(au.trigger, "manual"))))[0];
  await crear("Seguimientos a mano");
  const creada = await leer();
  if (creada) return creada;
  // El dueño ya le puso ese nombre a una suya (el nombre es único).
  await crear(`Seguimientos a mano (${id.slice(-4)})`);
  return (await leer())!;
}

const programarEntrada = z
  .object({
    conversationId: z.string().min(1),
    dueAt: z.string().datetime().optional(),
    day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional(),
    reason: z.string().trim().min(3).max(160),
  })
  .strict()
  .refine((v) => !!v.dueAt || !!v.day, { message: "Da dueAt (ISO) o day (+ time) en la hora del negocio" });

export async function programarManual(organizationId: string, cuerpo: unknown, quien: string) {
  const r = programarEntrada.safeParse(cuerpo);
  if (!r.success) throw invalido(r.error);
  const d = r.data;
  const db = getDb();
  const negocio = await cargarNegocio(organizationId);
  const c = schema.conversation;
  const [conv] = await db
    .select({
      id: c.id,
      contactId: c.contactId,
      isTest: c.isTest,
      channel: c.channel,
      handoffAt: c.handoffAt,
      aiEnabled: c.aiEnabled,
      aiPausedUntil: c.aiPausedUntil,
      aiPausedByHandAt: c.aiPausedByHandAt,
      handoffReason: c.handoffReason,
      lastTeamOutAt: c.lastTeamOutAt,
      contactoPausado: schema.contact.aiPaused,
      optOut: schema.contact.followupOptOut,
      archivado: sql<boolean>`${schema.contact.archivedAt} is not null`,
      lastInboundAt: c.lastInboundAt,
      stageKind: schema.pipelineStage.kind,
    })
    .from(c)
    .innerJoin(schema.contact, eq(schema.contact.id, c.contactId))
    .leftJoin(schema.lead, and(eq(schema.lead.contactId, c.contactId), eq(schema.lead.organizationId, organizationId)))
    .leftJoin(schema.pipelineStage, eq(schema.pipelineStage.id, schema.lead.stageId))
    .where(scoped(c.organizationId, organizationId, eq(c.id, d.conversationId)))
    .limit(1);
  if (!conv) throw new AutomatizacionError(404, "not_found", "Conversación no encontrada");
  const motivo = motivoParaNoActuar({ ...conv, stageKind: conv.stageKind ?? null, conTraspasoHoras: null, mensajes: 99, tieneActivo: false }, "enviar");
  if (motivo) throw new AutomatizacionError(409, motivo, `No se puede programar: ${MOTIVOS_LEGIBLES[motivo]}.`);

  if (!negocio.zonaConfirmada) throw sinZona();
  const ahora = new Date();
  const pedido = d.dueAt ? new Date(d.dueAt) : zonedWallClockToUtc(d.day!, d.time ?? horaDeMinutos(Math.max(negocio.politica.inicio, 630)), negocio.zona);
  if (!pedido || Number.isNaN(pedido.getTime())) throw new AutomatizacionError(422, "invalid_input", "Fecha inválida");
  if (pedido.getTime() < ahora.getTime() - 2 * 60_000) {
    throw new AutomatizacionError(422, "fecha_pasada", "Esa hora ya pasó: elige una que todavía no llega.");
  }
  if (pedido.getTime() > ahora.getTime() + LIMITES.diasAdelanteMax * 86_400_000) {
    throw new AutomatizacionError(422, "muy_lejos", `Como mucho ${LIMITES.diasAdelanteMax} días adelante.`);
  }
  const dueAt = aplicarHorario(new Date(Math.max(pedido.getTime(), ahora.getTime() + 60_000)), negocio.zona, negocio.politica);
  if (!dentroDeTopes(await enviadosAlContacto(organizationId, conv.contactId, ahora), dueAt, negocio.zona, negocio.politica)) {
    throw new AutomatizacionError(409, "tope_contacto", `No se puede programar: ${MOTIVOS_LEGIBLES.tope_contacto}.`);
  }
  const a = await automatizacionManual(organizationId, quien);
  if (!a.enabled) throw new AutomatizacionError(409, "automatizacion_apagada", "Los seguimientos a mano están apagados.");
  const id = newId("scheduledFollowup");
  try {
    await db.insert(schema.scheduledFollowup).values({
      id,
      organizationId,
      automationId: a.id,
      conversationId: conv.id,
      contactId: conv.contactId,
      eventKey: `manual:${id}`,
      status: "programado",
      dueAt,
      seenInboundAt: conv.lastInboundAt,
      reason: d.reason,
      createdBy: quien,
    });
  } catch (err) {
    if (esDuplicado(err)) throw new AutomatizacionError(409, "ya_hay_uno", "Esa conversación ya tiene un seguimiento programado: cancélalo antes.");
    throw err;
  }
  avisar(organizationId, conv.id);
  const [fila] = await db.select().from(schema.scheduledFollowup).where(scoped(schema.scheduledFollowup.organizationId, organizationId, eq(schema.scheduledFollowup.id, id)));
  const [s] = await serializarSeguimientos(organizationId, [fila!]);
  return s!;
}

export async function cancelarSeguimiento(organizationId: string, id: string, quien: string) {
  const sf = schema.scheduledFollowup;
  const [fila] = await getDb().select().from(sf).where(scoped(sf.organizationId, organizationId, eq(sf.id, id)));
  if (!fila) throw new AutomatizacionError(404, "not_found", "Seguimiento no encontrado");
  const filas = await getDb()
    .update(sf)
    .set({ status: "cancelado", statusReason: "cancelado_a_mano", cancelledBy: quien, updatedAt: new Date() })
    .where(scoped(sf.organizationId, organizationId, eq(sf.id, id), eq(sf.status, "programado")))
    .returning();
  if (!filas.length) throw new AutomatizacionError(409, "ya_no_esta_programado", `Ese seguimiento ya está «${fila.status}».`);
  avisar(organizationId, fila.conversationId);
  const [s] = await serializarSeguimientos(organizationId, filas);
  return s!;
}

export async function cambiarOptOut(organizationId: string, contactId: string, cuerpo: unknown, quien: string) {
  const r = z.object({ optOut: z.boolean() }).strict().safeParse(cuerpo);
  if (!r.success) throw invalido(r.error);
  const res = await marcarOptOut(organizationId, contactId, r.data.optOut, quien);
  if (!res) throw new AutomatizacionError(404, "not_found", "Contacto no encontrado");
  return res;
}

// ─── Vista previa ───────────────────────────────────────────────────────────

const previewEntrada = z
  .object({
    days: z.number().int().min(1).max(LIMITES.vistaPreviaDiasMax).default(7),
    limit: z.number().int().min(1).max(LIMITES.vistaPreviaMax).default(30),
    confirmCost: z.boolean().default(false),
  })
  .strict();

/**
 * Corre el juicio sobre conversaciones reales recientes SIN escribir nada:
 * ni filas, ni mensajes, ni opt-out. Sin `confirmCost` solo cuenta y estima.
 * Cada conversación se juzga como si fuera el momento en que se calló.
 */
export async function vistaPrevia(organizationId: string, id: string, cuerpo: unknown) {
  const a = await laAutomatizacion(organizationId, id);
  if (a.trigger !== "silencio") throw new AutomatizacionError(422, "trigger_no_disponible", "La vista previa es para automatizaciones de silencio.");
  const r = previewEntrada.safeParse(cuerpo ?? {});
  if (!r.success) throw invalido(r.error);
  const p = r.data;
  const horas = Number((a.triggerParams as { horas?: number }).horas ?? LIMITES.horasSilencioDefecto);
  const ahora = new Date();
  const c = schema.conversation;
  const m = schema.message;
  const candidatas = await getDb()
    .select({
      id: c.id,
      contactName: schema.contact.name,
      lastInboundAt: c.lastInboundAt,
      isTest: c.isTest,
      channel: c.channel,
      handoffAt: c.handoffAt,
      aiEnabled: c.aiEnabled,
      aiPausedUntil: c.aiPausedUntil,
      aiPausedByHandAt: c.aiPausedByHandAt,
      handoffReason: c.handoffReason,
      lastTeamOutAt: c.lastTeamOutAt,
      contactoPausado: schema.contact.aiPaused,
      ultimoSaliente: sql<Date | null>`(select max(${m.createdAt}) from ${m} where ${m.organizationId} = ${organizationId} and ${m.conversationId} = ${c.id} and ${m.direction} = 'out' and ${m.status} <> 'failed')`.mapWith(fechaDeLaBase),
    })
    .from(c)
    .innerJoin(schema.contact, eq(schema.contact.id, c.contactId))
    .leftJoin(schema.lead, and(eq(schema.lead.contactId, c.contactId), eq(schema.lead.organizationId, organizationId)))
    .leftJoin(schema.pipelineStage, eq(schema.pipelineStage.id, schema.lead.stageId))
    .where(
      scoped(
        c.organizationId,
        organizationId,
        eq(c.isTest, false),
        filtroDeTraspaso(a.conTraspasoHoras, ahora),
        eq(schema.contact.followupOptOut, false),
        isNull(schema.contact.archivedAt),
        sql`coalesce(${schema.pipelineStage.kind}, 'open') = 'open'`,
        gte(c.lastInboundAt, new Date(ahora.getTime() - p.days * 86_400_000)),
        lte(c.lastInboundAt, new Date(ahora.getTime() - horas * 3_600_000)),
        sql`exists (select 1 from ${m} where ${m.organizationId} = ${organizationId} and ${m.conversationId} = ${c.id} and ${m.direction} = 'out' and ${m.status} <> 'failed' and ${m.createdAt} > ${c.lastInboundAt})`,
        sql`(select count(*) from ${m} where ${m.organizationId} = ${organizationId} and ${m.conversationId} = ${c.id}) >= ${LIMITES.mensajesMinimos}`
      )
    )
    .orderBy(desc(c.lastInboundAt))
    .limit(p.limit)
    // 085 — La regla 2 completa (pausa a mano, traspasos firmes, equipo
    // reciente): lo que el motor no juzgaría tampoco se cuenta aquí.
    .then((filas) =>
      filas.filter(
        (f) =>
          motivoParaNoActuar(
            { ...f, optOut: false, archivado: false, stageKind: "open", conTraspasoHoras: a.conTraspasoHoras, mensajes: 99, tieneActivo: false },
            "enviar",
            ahora
          ) === null
      )
    );

  const estimatedTokens = { input: candidatas.length * TOKENS_JUICIO.entrada, output: candidatas.length * TOKENS_JUICIO.salida };
  if (!p.confirmCost) {
    return {
      candidates: candidatas.length,
      estimatedTokens,
      note: "Nada se juzgó todavía. Para correrla, repite con confirmCost: true (gasta saldo del proveedor de IA del negocio).",
    };
  }

  const negocio = await cargarNegocio(organizationId);
  const ejemplos: { conversationId: string; contactName: string; traspasada: boolean; day: string; dueAtLocal: string; reason: string; signal: string; plannedText: string | null }[] = [];
  const descartes: Record<string, number> = {};
  let entrada = 0;
  let salida = 0;
  let programaria = 0;
  let juzgadas = 0;
  let errorDeLlave: string | null = null;

  // De 5 en 5: 50 juicios en serie tardarían demasiado para una petición.
  for (let i = 0; i < candidatas.length && !errorDeLlave; i += 5) {
    await Promise.all(
      candidatas.slice(i, i + 5).map(async (cand) => {
        if (!cand.lastInboundAt) return;
        // El momento en que se habría juzgado: `horas` después del último del cliente.
        const momento = new Date(Math.min(ahora.getTime(), cand.lastInboundAt.getTime() + horas * 3_600_000));
        const dias = diasPermitidos(momento, negocio.zona, negocio.politica, a.maxDaysAhead);
        const mensajes = await cargarMensajes(organizationId, cand.id, negocio.zona, MAX_MENSAJES_JUICIO);
        const j = await juzgar(organizationId, {
          negocio: negocio.nombre,
          agente: negocio.agente.name,
          objetivo: a.objective,
          instrucciones: a.instructions,
          ahoraLocal: etiquetaLocal(momento, negocio.zona),
          dias,
          mensajes,
          traspasada: !!cand.handoffAt,
        });
        entrada += j.uso.entrada;
        salida += j.uso.salida;
        if ("error" in j) {
          if (["sin_credencial", "sin_modelo", "proveedor_401", "proveedor_402", "proveedor_403"].includes(j.error)) errorDeLlave = j.error;
          descartes[`error:${j.error}`] = (descartes[`error:${j.error}`] ?? 0) + 1;
          return;
        }
        juzgadas++;
        if (j.juicio.accion === "nada") {
          descartes[j.juicio.motivo] = (descartes[j.juicio.motivo] ?? 0) + 1;
          return;
        }
        programaria++;
        if (ejemplos.length < 5) {
          ejemplos.push({
            conversationId: cand.id,
            contactName: cand.contactName,
            traspasada: !!cand.handoffAt,
            day: j.juicio.dia,
            dueAtLocal: `${j.juicio.dia} (${j.juicio.franja})`,
            reason: j.juicio.motivo,
            signal: j.juicio.senal,
            plannedText: j.juicio.textoPrevisto,
          });
        }
      })
    );
  }
  if (errorDeLlave) {
    throw new AutomatizacionError(409, "sin_llave_ia", `El proveedor de IA no respondió (${errorDeLlave}).`);
  }
  return {
    candidates: candidatas.length,
    judged: juzgadas,
    wouldSchedule: programaria,
    examples: ejemplos,
    discardedReasons: descartes,
    tokens: { input: entrada, output: salida },
    note: "Vista previa: no se programó ni se envió nada. Los días son relativos al momento en que cada cliente se calló.",
  };
}

export async function leerOptOut(organizationId: string, contactId: string) {
  const [c] = await getDb()
    .select({ id: schema.contact.id, optOut: schema.contact.followupOptOut })
    .from(schema.contact)
    .where(scoped(schema.contact.organizationId, organizationId, eq(schema.contact.id, contactId)));
  if (!c) throw new AutomatizacionError(404, "not_found", "Contacto no encontrado");
  return { contactId: c.id, optOut: c.optOut };
}

/** La zona del negocio, para que la pantalla escriba las horas en su idioma. */
export async function zonaDelNegocio(organizationId: string): Promise<string> {
  return (await cargarNegocio(organizationId)).zona;
}
