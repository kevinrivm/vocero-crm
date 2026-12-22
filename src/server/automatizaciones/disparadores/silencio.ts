import { and, desc, eq, gte, isNull, lte, sql } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { scoped } from "@/lib/db/tenant";

/**
 * 085 — El disparador `silencio`: conversaciones donde el cliente lleva
 * `horas` callado, la última palabra fue del negocio y la ventana sigue
 * abierta. Todo lo que se puede descartar barato se descarta aquí, en el SQL
 * (prueba, en manos de una persona, opt-out, lead cerrado, ya juzgado); lo
 * demás lo decide `reglas.ts`.
 */

const HORA = 3_600_000;
/** Lo último que se escribió (de quien sea) tiene que tener al menos esto. */
const QUIETO_MIN_MS = 30 * 60_000;

/** La fecha como la devuelve un `sql` crudo (texto UTC sin zona). */
export function fechaDeLaBase(v: unknown): Date | null {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return v;
  const texto = String(v);
  return new Date(/(Z|[+-]\d{2}(:?\d{2})?)$/.test(texto) ? texto : `${texto}+0000`);
}

export function claveSilencio(automationId: string, conversationId: string, lastInboundAt: Date): string {
  // Milisegundos desde 1970: el SQL de abajo arma la misma clave con
  // `extract(epoch …)` y los dos truncan los microsegundos igual.
  return `silencio:${automationId}:${conversationId}:${lastInboundAt.getTime()}`;
}

export type Candidato = {
  conversationId: string;
  contactId: string;
  contactName: string;
  lastInboundAt: Date;
  channel: string;
  isTest: boolean;
  handoffAt: Date | null;
  aiEnabled: boolean;
  aiPausedUntil: Date | null;
  aiPausedByHandAt: Date | null;
  handoffReason: string | null;
  lastTeamOutAt: Date | null;
  contactoPausado: boolean;
  optOut: boolean;
  archivado: boolean;
  stageKind: "open" | "won" | "lost" | null;
  mensajes: number;
};

/**
 * 085 — El filtro de «en manos de una persona». Sin `conTraspasoHoras`,
 * sin traspaso. Con él, también las traspasadas en
 * las que el traspaso y la última salida del equipo ya tienen esas horas. La
 * regla 2 completa (pausa a mano, traspasos firmes) la decide `reglas.ts`.
 */
export function filtroDeTraspaso(conTraspasoHoras: number | null, ahora: Date) {
  const c = schema.conversation;
  if (conTraspasoHoras === null) return sql`${c.handoffAt} is null`;
  const limite = new Date(ahora.getTime() - conTraspasoHoras * HORA);
  return sql`(${c.handoffAt} is null
    or greatest(${c.handoffAt}, ${c.lastTeamOutAt}) <= ${limite.toISOString()}::timestamp)`;
}

export async function candidatosSilencio(
  organizationId: string,
  automationId: string,
  horas: number,
  ahora: Date,
  limite: number,
  /** 085 — `automation.con_traspaso_horas`. */
  conTraspasoHoras: number | null = null
): Promise<Candidato[]> {
  const db = getDb();
  const c = schema.conversation;
  const m = schema.message;
  const sf = schema.scheduledFollowup;
  const desde = new Date(ahora.getTime() - 24 * HORA);
  const hasta = new Date(ahora.getTime() - horas * HORA);
  const quieto = new Date(ahora.getTime() - Math.min(horas * HORA, QUIETO_MIN_MS));
  const prefijo = `silencio:${automationId}:`;

  const filas = await db
    .select({
      conversationId: c.id,
      contactId: c.contactId,
      contactName: schema.contact.name,
      lastInboundAt: c.lastInboundAt,
      channel: c.channel,
      isTest: c.isTest,
      handoffAt: c.handoffAt,
      aiEnabled: c.aiEnabled,
      aiPausedUntil: c.aiPausedUntil,
      aiPausedByHandAt: c.aiPausedByHandAt,
      handoffReason: c.handoffReason,
      lastTeamOutAt: c.lastTeamOutAt,
      contactoPausado: schema.contact.aiPaused,
      optOut: schema.contact.followupOptOut,
      archivado: sql<boolean>`${schema.contact.archivedAt} is not null`,
      stageKind: schema.pipelineStage.kind,
      mensajes: sql<number>`(select count(*) from ${m} where ${m.organizationId} = ${organizationId} and ${m.conversationId} = ${c.id})`.mapWith(Number),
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
        filtroDeTraspaso(conTraspasoHoras, ahora),
        eq(schema.contact.followupOptOut, false),
        isNull(schema.contact.archivedAt),
        sql`coalesce(${schema.pipelineStage.kind}, 'open') = 'open'`,
        gte(c.lastInboundAt, desde),
        lte(c.lastInboundAt, hasta),
        lte(c.lastMessageAt, quieto),
        // La última palabra fue del negocio: hay un saliente no fallido
        // después del último mensaje del cliente.
        sql`exists (
          select 1 from ${m}
          where ${m.organizationId} = ${organizationId} and ${m.conversationId} = ${c.id}
            and ${m.direction} = 'out' and ${m.status} <> 'failed'
            and ${m.createdAt} > ${c.lastInboundAt}
        )`,
        // Este silencio no se ha juzgado con esta automatización.
        sql`not exists (
          select 1 from ${sf}
          where ${sf.organizationId} = ${organizationId}
            and ${sf.eventKey} = ${prefijo} || ${c.id} || ':' || floor(extract(epoch from ${c.lastInboundAt}) * 1000)::bigint::text
        )`
      )
    )
    .orderBy(desc(c.lastInboundAt))
    .limit(limite);

  return filas
    .filter((f) => f.lastInboundAt)
    .map((f) => ({ ...f, lastInboundAt: f.lastInboundAt!, stageKind: f.stageKind ?? null }));
}
