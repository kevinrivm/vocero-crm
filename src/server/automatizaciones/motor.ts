import { and, asc, eq, gt, lte, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { getDb, schema } from "@/lib/db";
import { newId } from "@/lib/db/ids";
import { scoped } from "@/lib/db/tenant";
import { anotarSalidaDelEquipo } from "@/server/inbox/reactivacion";
import { sendText } from "@/server/inbox/send";
import { isWindowOpen } from "@/server/inbox/window";
import { countVariables, sendTemplate } from "@/server/whatsapp/templates";
import { aplicarHorario, dentroDeHorario, diasPermitidos, etiquetaLocal, horaDeFranja } from "./calendario";
import { paramsSilencio, type VariableDePlantilla } from "./catalogo";
import { cargarConocimiento, cargarMensajes, cargarNegocio, type Negocio } from "./contexto";
import { candidatosSilencio, claveSilencio, type Candidato } from "./disparadores/silencio";
import { automatizacionesEnabled } from "./flag";
import { juzgar, MAX_MENSAJES_JUICIO, type Juicio } from "./juicio";
import { redactar } from "./redaccion";
import { dentroDeTopes, motivoParaNoActuar } from "./reglas";
import { avanzar, avisar, cancelarDelContacto, enviadosAlContacto, esDuplicado, liberar, tieneActivo } from "./programados";
import { nombreLimpio, resolverVariables, textoDeRespaldo } from "./variables";

/**
 * 085 — El motor: una vuelta de juicios y una de envíos. Nunca lanza: un fallo se anota y se sigue.
 */

export const TOPE_JUICIOS = 20;
export const TOPE_ENVIOS = 50;
const PAUSA_LLAVE_MS = 30 * 60_000;
/** Un tropiezo del proveedor de IA (429, 5xx, tarde): se vuelve a intentar pronto. */
const PAUSA_TROPIEZO_MS = 5 * 60_000;
/** Con tantos tropiezos en la MISMA conversación, el problema es de ella: se descarta. */
const TOPE_TROPIEZOS = 3;
/** Los juicios no pueden retrasar los envíos de las vueltas siguientes. */
const TOPE_JUICIOS_MS = 3 * 60_000;
const ATASCADO_MS = 10 * 60_000;
/** Más tarde que esto ya no sale: el servidor estuvo apagado y el día pasó. */
const CADUCA_MS = 24 * 3_600_000;

type Automatizacion = typeof schema.automation.$inferSelect;
type Fila = typeof schema.scheduledFollowup.$inferSelect;

export type ResultadoVuelta = {
  juzgados: number;
  programados: number;
  descartados: number;
  omitidos: number;
  enviados: number;
  cancelados: number;
  atencion: number;
  fallidos: number;
};

const vacio = (): ResultadoVuelta => ({
  juzgados: 0,
  programados: 0,
  descartados: 0,
  omitidos: 0,
  enviados: 0,
  cancelados: 0,
  atencion: 0,
  fallidos: 0,
});

const estado = globalThis as unknown as {
  automatizacionesPausa?: Map<string, number>;
  automatizacionesTropiezos?: Map<string, number>;
};
/** Hasta cuándo no se le pide nada a la IA de un negocio. */
const pausaDeIa = () => (estado.automatizacionesPausa ??= new Map<string, number>());
/** Tropiezos por evento. En memoria: si el proceso reinicia, se vuelve a contar. */
const tropiezos = () => (estado.automatizacionesTropiezos ??= new Map<string, number>());

/**
 * La hora de esta vuelta, que avanza mientras corre. Con la IA lenta una
 * vuelta dura minutos, y el horario y la ventana de 24 h se miran con la hora
 * de cada mensaje, no con la del principio. Parte de `now` (el guion manda la suya).
 */
type Reloj = () => Date;
function relojDesde(now: Date): Reloj {
  const inicio = Date.now();
  return () => new Date(now.getTime() + (Date.now() - inicio));
}

/** Los códigos que dicen «la llave de IA del negocio no sirve ahora». */
const ERRORES_DE_LLAVE = new Set(["sin_credencial", "sin_modelo", "proveedor_401", "proveedor_402", "proveedor_403", "credencial_pausada"]);

export async function runAutomatizaciones(now: Date = new Date()): Promise<ResultadoVuelta> {
  const res = vacio();
  if (!automatizacionesEnabled()) return res;
  try {
    const reloj = relojDesde(now);
    await cerrarAtascados(now);
    // Primero lo que ya tiene hora: leer conversaciones puede tardar.
    await vueltaDeEnvios(reloj, res);
    await vueltaDeJuicios(reloj, res);
  } catch (err) {
    console.warn(`[automatizaciones] vuelta fallida: ${(err as Error).message}`);
  }
  return res;
}

/**
 * Una fila `juzgando` vieja (el proceso murió a medio juicio) se libera para
 * volver a juzgarse; una `enviando` vieja no se sabe si salió: `incierto`, sin
 * reintento.
 */
async function cerrarAtascados(now: Date) {
  const sf = schema.scheduledFollowup;
  const viejo = new Date(now.getTime() - ATASCADO_MS);
  const db = getDb();
  await db.delete(sf).where(and(eq(sf.status, "juzgando"), lte(sf.updatedAt, viejo)));
  await db
    .update(sf)
    .set({ status: "incierto", statusReason: "envio_incierto", lastError: "interrumpido", updatedAt: now })
    .where(and(eq(sf.status, "enviando"), lte(sf.updatedAt, viejo)));
}

// ─── Juicios ────────────────────────────────────────────────────────────────

async function vueltaDeJuicios(reloj: Reloj, res: ResultadoVuelta) {
  const limite = reloj().getTime() + TOPE_JUICIOS_MS;
  const aTiempo = () => reloj().getTime() < limite;
  const db = getDb();
  const au = schema.automation;
  const encendidas = await db
    .select()
    .from(au)
    .where(and(eq(au.enabled, true), eq(au.trigger, "silencio")))
    .orderBy(asc(au.createdAt));

  let restantes = TOPE_JUICIOS;
  const negocios = new Map<string, Negocio>();
  for (const automation of encendidas) {
    if (restantes <= 0 || !aTiempo()) break;
    const org = automation.organizationId;
    if ((pausaDeIa().get(org) ?? 0) > reloj().getTime()) continue;
    try {
      const params = paramsSilencio.safeParse(automation.triggerParams);
      if (!params.success) continue;
      let negocio = negocios.get(org);
      if (!negocio) {
        negocio = await cargarNegocio(org);
        negocios.set(org, negocio);
      }
      const candidatos = await candidatosSilencio(org, automation.id, params.data.horas, reloj(), restantes * 3, automation.conTraspasoHoras);
      for (const c of candidatos) {
        if (restantes <= 0 || !aTiempo()) break;
        const r = await juzgarCandidato(automation, c, negocio, reloj);
        if (r === "llave" || r === "tropiezo") {
          pausaDeIa().set(org, reloj().getTime() + (r === "llave" ? PAUSA_LLAVE_MS : PAUSA_TROPIEZO_MS));
          break;
        }
        if (r === "juzgado" || r === "programado") {
          restantes--;
          res.juzgados++;
        }
        if (r === "programado") res.programados++;
        else if (r === "juzgado") res.descartados++;
        else if (r === "omitido") res.omitidos++;
      }
    } catch (err) {
      console.warn(`[automatizaciones] juicios de ${automation.id}: ${(err as Error).message}`);
    }
  }
}

type ResultadoCandidato = "omitido" | "ocupado" | "juzgado" | "programado" | "llave" | "tropiezo";

/** El último mensaje del cliente, como está AHORA en la base. */
async function ultimoDelCliente(organizationId: string, conversationId: string): Promise<Date | null> {
  const c = schema.conversation;
  const [fila] = await getDb().select({ at: c.lastInboundAt }).from(c).where(scoped(c.organizationId, organizationId, eq(c.id, conversationId)));
  return fila?.at ?? null;
}

async function juzgarCandidato(a: Automatizacion, c: Candidato, negocio: Negocio, reloj: Reloj): Promise<ResultadoCandidato> {
  const org = a.organizationId;
  const now = reloj();
  // La lista se leyó de una vez y se juzga en serie: si el cliente ya volvió, no hay silencio.
  if ((await ultimoDelCliente(org, c.conversationId))?.getTime() !== c.lastInboundAt.getTime()) return "ocupado";
  const db = getDb();
  const sf = schema.scheduledFollowup;
  const eventKey = claveSilencio(a.id, c.conversationId, c.lastInboundAt);
  const base = {
    organizationId: org,
    automationId: a.id,
    conversationId: c.conversationId,
    contactId: c.contactId,
    eventKey,
    seenInboundAt: c.lastInboundAt,
    createdBy: "motor",
  };

  // Las reglas fijas que no pudo descartar el SQL.
  const activo = await tieneActivo(org, c.conversationId);
  let motivo: string | null = motivoParaNoActuar({ ...c, conTraspasoHoras: a.conTraspasoHoras, tieneActivo: activo }, "juzgar", now);
  if (!motivo && !dentroDeTopes(await enviadosAlContacto(org, c.contactId, now), now, negocio.zona, negocio.politica)) {
    motivo = "tope_contacto";
  }
  if (motivo) {
    await db.insert(sf).values({ id: newId("scheduledFollowup"), ...base, status: "omitido", statusReason: motivo }).onConflictDoNothing();
    return "omitido";
  }

  // Reclamar el evento ANTES de gastar en el modelo: el índice único es el candado.
  const id = newId("scheduledFollowup");
  const reclamada = await db.insert(sf).values({ id, ...base, status: "juzgando" }).onConflictDoNothing().returning({ id: sf.id });
  if (!reclamada.length) return "ocupado";

  const dias = diasPermitidos(now, negocio.zona, negocio.politica, a.maxDaysAhead);
  const mensajes = await cargarMensajes(org, c.conversationId, negocio.zona, MAX_MENSAJES_JUICIO);
  const r = await juzgar(org, {
    negocio: negocio.nombre,
    agente: negocio.agente.name,
    objetivo: a.objective,
    instrucciones: a.instructions,
    ahoraLocal: etiquetaLocal(now, negocio.zona),
    dias,
    mensajes,
    traspasada: !!c.handoffAt,
  });
  if ("error" in r) {
    if (ERRORES_DE_LLAVE.has(r.error)) {
      await liberar(org, id);
      return "llave";
    }
    const van = (tropiezos().get(eventKey) ?? 0) + 1;
    if (van < TOPE_TROPIEZOS) {
      tropiezos().set(eventKey, van);
      await liberar(org, id);
    } else {
      tropiezos().delete(eventKey);
      await avanzar(org, id, ["juzgando"], { status: "descartado", statusReason: `error:${r.error}` });
    }
    return "tropiezo";
  }
  tropiezos().delete(eventKey);
  return aplicarJuicio(org, id, c, r.juicio, r.uso, negocio, reloj());
}

async function aplicarJuicio(
  org: string,
  id: string,
  c: Pick<Candidato, "conversationId" | "contactId" | "lastInboundAt">,
  j: Juicio,
  uso: { entrada: number; salida: number },
  negocio: Negocio,
  now: Date
): Promise<"juzgado" | "programado"> {
  const tokens = { judgeTokensIn: uso.entrada, judgeTokensOut: uso.salida };
  if (j.accion === "nada") {
    await avanzar(org, id, ["juzgando"], { status: "descartado", statusReason: j.motivo, ...tokens });
    if (j.noContactar) {
      await getDb()
        .update(schema.contact)
        .set({ followupOptOut: true, followupOptOutAt: now, updatedAt: now })
        .where(scoped(schema.contact.organizationId, org, eq(schema.contact.id, c.contactId)));
      await cancelarDelContacto(org, c.contactId, "opt_out", "motor");
    }
    return "juzgado";
  }
  // Escribió mientras la IA leía: lo que decidió ya es viejo.
  if ((await ultimoDelCliente(org, c.conversationId))?.getTime() !== c.lastInboundAt.getTime()) {
    await avanzar(org, id, ["juzgando"], { status: "omitido", statusReason: "cliente_escribio", ...tokens });
    return "juzgado";
  }
  const dueAt = horaDeFranja(j.dia, j.franja, negocio.zona, negocio.politica, now);
  try {
    await avanzar(org, id, ["juzgando"], {
      status: "programado",
      dueAt,
      reason: j.motivo,
      signal: j.senal,
      signalKind: j.tipo,
      product: j.producto,
      plannedText: j.textoPrevisto,
      ...tokens,
    });
  } catch (err) {
    // Otra automatización programó primero en esta conversación.
    if (!esDuplicado(err)) throw err;
    await avanzar(org, id, ["juzgando"], { status: "omitido", statusReason: "ya_hay_uno", reason: j.motivo, ...tokens });
    return "juzgado";
  }
  avisar(org, c.conversationId);
  return "programado";
}

// ─── Envíos ─────────────────────────────────────────────────────────────────

/**
 * Reclama el siguiente vencido: `programado` → `enviando`, en una transacción
 * corta. De uno en uno: si el proceso muere, solo ese queda en duda.
 */
async function reclamarVencido(now: Date): Promise<Fila | null> {
  const sf = schema.scheduledFollowup;
  return getDb().transaction(async (tx) => {
    const [f] = await tx
      .select()
      .from(sf)
      .where(and(eq(sf.status, "programado"), lte(sf.dueAt, now)))
      .orderBy(asc(sf.dueAt))
      .limit(1)
      .for("update", { skipLocked: true });
    if (!f) return null;
    await tx
      .update(sf)
      .set({ status: "enviando", attemptId: randomUUID(), updatedAt: now })
      .where(and(eq(sf.id, f.id), eq(sf.status, "programado")));
    return f;
  });
}

async function vueltaDeEnvios(reloj: Reloj, res: ResultadoVuelta) {
  const negocios = new Map<string, Negocio>();
  for (let n = 0; n < TOPE_ENVIOS; n++) {
    const f = await reclamarVencido(reloj());
    if (!f) return;
    try {
      let negocio = negocios.get(f.organizationId);
      if (!negocio) {
        negocio = await cargarNegocio(f.organizationId);
        negocios.set(f.organizationId, negocio);
      }
      const r = await enviarUno(f, negocio, reloj);
      if (r !== "aplazado") res[r]++;
    } catch (err) {
      const mensaje = (err instanceof Error ? err.message : String(err)).slice(0, 500);
      // Meta no contestó: pudo haberlo recibido. No se da por fallido.
      const enDuda = (err as { code?: string } | null)?.code === "meta_unavailable";
      await avanzar(f.organizationId, f.id, ["enviando"], {
        status: enDuda ? "incierto" : "fallido",
        statusReason: enDuda ? "envio_incierto" : "envio_fallido",
        lastError: mensaje,
      }).catch(() => {});
      res.fallidos++;
    } finally {
      avisar(f.organizationId, f.conversationId);
    }
  }
}

type ResultadoEnvio = "enviados" | "cancelados" | "atencion" | "fallidos" | "aplazado";

/**
 * Revisión final (regla fija 6): todo pudo cambiar desde que se programó. Lee
 * la base cada vez, y devuelve el motivo para no enviar o lo que se leyó.
 */
async function revisar(f: Fila, negocio: Negocio, now: Date) {
  const org = f.organizationId;
  const db = getDb();
  const [a] = await db.select().from(schema.automation).where(scoped(schema.automation.organizationId, org, eq(schema.automation.id, f.automationId)));
  if (!a) return { motivo: "automatizacion_borrada" };
  if (!a.enabled) return { motivo: "automatizacion_apagada" };

  const c = schema.conversation;
  const [conv] = await db
    .select({
      id: c.id,
      isTest: c.isTest,
      channel: c.channel,
      handoffAt: c.handoffAt,
      aiEnabled: c.aiEnabled,
      aiPausedUntil: c.aiPausedUntil,
      aiPausedByHandAt: c.aiPausedByHandAt,
      handoffReason: c.handoffReason,
      lastTeamOutAt: c.lastTeamOutAt,
      contactoPausado: schema.contact.aiPaused,
      lastInboundAt: c.lastInboundAt,
      contactName: schema.contact.name,
      optOut: schema.contact.followupOptOut,
      archivado: sql<boolean>`${schema.contact.archivedAt} is not null`,
      stageKind: schema.pipelineStage.kind,
      amountCents: schema.lead.amountCents,
      currency: schema.lead.currency,
    })
    .from(c)
    .innerJoin(schema.contact, eq(schema.contact.id, c.contactId))
    .leftJoin(schema.lead, and(eq(schema.lead.contactId, c.contactId), eq(schema.lead.organizationId, org)))
    .leftJoin(schema.pipelineStage, eq(schema.pipelineStage.id, schema.lead.stageId))
    .where(scoped(c.organizationId, org, eq(c.id, f.conversationId)))
    .limit(1);
  if (!conv) return { motivo: "conversacion_borrada" };

  const motivo = motivoParaNoActuar(
    { ...conv, stageKind: conv.stageKind ?? null, conTraspasoHoras: a.conTraspasoHoras, mensajes: 0, tieneActivo: false },
    "enviar",
    now
  );
  if (motivo) return { motivo };
  // Contra lo que se leyó al decidir, no contra la hora en que se guardó: el
  // cliente pudo escribir mientras la IA pensaba.
  if (conv.lastInboundAt && conv.lastInboundAt > (f.seenInboundAt ?? f.createdAt)) return { motivo: "cliente_escribio" };
  const m = schema.message;
  const [humano] = await db
    .select({ id: m.id })
    .from(m)
    .where(
      scoped(
        m.organizationId,
        org,
        eq(m.conversationId, f.conversationId),
        eq(m.direction, "out"),
        eq(m.aiGenerated, false),
        gt(m.createdAt, f.createdAt),
        sql`${m.status} <> 'failed'`
      )
    )
    .limit(1);
  if (humano) return { motivo: "persona_contesto" };
  if (!dentroDeTopes(await enviadosAlContacto(org, f.contactId, now), now, negocio.zona, negocio.politica)) {
    return { motivo: "tope_contacto" };
  }
  return { motivo: null, a, conv };
}

async function enviarUno(f: Fila, negocio: Negocio, reloj: Reloj): Promise<ResultadoEnvio> {
  const org = f.organizationId;
  const cancelar = async (motivo: string, extra = {}): Promise<ResultadoEnvio> => {
    await avanzar(org, f.id, ["enviando"], { status: "cancelado", statusReason: motivo, ...extra });
    return "cancelados";
  };
  const atencion = async (motivo: string, extra = {}): Promise<ResultadoEnvio> => {
    await avanzar(org, f.id, ["enviando"], { status: "atencion", statusReason: motivo, ...extra });
    return "atencion";
  };
  const aplazar = async (dueAt: Date, extra = {}): Promise<ResultadoEnvio> => {
    await avanzar(org, f.id, ["enviando"], { status: "programado", dueAt, ...extra });
    return "aplazado";
  };

  const now = reloj();
  const r1 = await revisar(f, negocio, now);
  if (r1.motivo !== null) return cancelar(r1.motivo);
  const { a, conv } = r1;
  // Tarde: el servidor estuvo apagado a la hora. De noche se aplaza al
  // siguiente horario; pasado un día ya no tiene sentido.
  if (f.dueAt && now.getTime() - f.dueAt.getTime() > CADUCA_MS) return cancelar("caducado");
  if (!dentroDeHorario(now, negocio.zona, negocio.politica)) {
    return aplazar(aplicarHorario(now, negocio.zona, negocio.politica));
  }

  let enviado: { messageId: string };
  let via: "ia" | "respaldo" | "plantilla";
  let alFinal = conv;
  const tokens: { draftTokensIn?: number; draftTokensOut?: number } = {};
  if (isWindowOpen(conv.lastInboundAt, now)) {
    const mensajes = await cargarMensajes(org, f.conversationId, negocio.zona, 40);
    const r = await redactar(org, {
      negocio: negocio.nombre,
      agente: negocio.agente,
      conocimiento: await cargarConocimiento(org),
      objetivo: a.objective,
      instrucciones: a.instructions,
      motivo: f.reason ?? "retomar la conversación",
      senal: f.signal,
      nombreCliente: nombreLimpio(conv.contactName),
      ahoraLocal: etiquetaLocal(now, negocio.zona),
      mensajes,
    });
    tokens.draftTokensIn = r.uso.entrada;
    tokens.draftTokensOut = r.uso.salida;
    let texto: string | null = "texto" in r ? r.texto : null;
    via = "ia";
    if (!texto && a.fallbackText) {
      texto = textoDeRespaldo(a.fallbackText, conv.contactName);
      via = "respaldo";
    }
    if (!texto) return atencion("sin_respaldo", tokens);
    // La IA tardó en redactar: en esos segundos el cliente pudo escribir, el
    // equipo contestar o alguien apagarla. Se revisa todo otra vez.
    const despues = reloj();
    const r2 = await revisar(f, negocio, despues);
    if (r2.motivo !== null) return cancelar(r2.motivo, tokens);
    if (!dentroDeHorario(despues, negocio.zona, negocio.politica)) {
      return aplazar(aplicarHorario(despues, negocio.zona, negocio.politica), tokens);
    }
    // Se cerró la ventana justo ahora: la siguiente pasada va por plantilla.
    if (!isWindowOpen(r2.conv.lastInboundAt, despues)) return aplazar(despues, tokens);
    alFinal = r2.conv;
    enviado = await sendText({ organizationId: org, conversationId: f.conversationId, text: texto, aiGenerated: false });
  } else {
    if (conv.channel !== "whatsapp" || !a.templateId) return atencion("sin_ventana_ni_plantilla");
    const [t] = await getDb()
      .select()
      .from(schema.template)
      .where(scoped(schema.template.organizationId, org, eq(schema.template.id, a.templateId)));
    if (!t || t.status !== "approved") return atencion("plantilla_no_aprobada");
    const mapeo = a.templateVars as VariableDePlantilla[];
    if (countVariables(t.body) !== mapeo.length) return atencion("variables_no_cuadran");
    const v = resolverVariables(mapeo, {
      contacto: conv.contactName,
      negocio: negocio.nombre,
      producto: f.product,
      montoCentavos: conv.amountCents ?? null,
      moneda: conv.currency ?? null,
    });
    if (!v.ok) return atencion(`variable_faltante:${v.faltante}`);
    enviado = await sendTemplate({ organizationId: org, conversationId: f.conversationId, templateId: t.id, variables: v.valores });
    via = "plantilla";
  }

  // Es un mensaje del negocio: el cerebro se entera en el próximo despacho
  // (`humanAttention`). Salvo con traspaso o con la IA en pausa: ahí no fue una
  // persona, y mover `last_team_out_at` haría creer que el equipo la sigue
  // atendiendo y la IA no volvería cuando el cliente conteste.
  if (!alFinal.handoffAt && alFinal.aiEnabled) {
    await anotarSalidaDelEquipo(org, f.conversationId).catch(() => {});
  }
  await avanzar(org, f.id, ["enviando"], {
    status: "enviado",
    sentVia: via,
    messageId: enviado.messageId,
    sentAt: reloj(),
    ...tokens,
  });
  return "enviados";
}

// ─── El barrido ─────────────────────────────────────────────────────────────

const INTERVALO_MS = 60_000;
const barrido = globalThis as unknown as {
  automatizacionesTimer?: ReturnType<typeof setInterval>;
  automatizacionesCorriendo?: boolean;
};

/** Cada minuto, con la bandera encendida, una vuelta a la vez por proceso. */
export function startAutomatizacionesWorker(): void {
  if (!automatizacionesEnabled() || barrido.automatizacionesTimer) return;
  barrido.automatizacionesTimer = setInterval(() => {
    if (barrido.automatizacionesCorriendo) return;
    barrido.automatizacionesCorriendo = true;
    void (async () => {
      try {
        await runAutomatizaciones();
      } finally {
        barrido.automatizacionesCorriendo = false;
      }
    })();
  }, INTERVALO_MS);
  barrido.automatizacionesTimer.unref();
}
