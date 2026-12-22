import { and, desc, eq, gt, sql } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { scoped } from "@/lib/db/tenant";
import { isWindowOpen, replyWindow, windowRemainingMs } from "@/server/inbox/window";
import { capabilitiesFor, windowMsFor } from "@/server/channels/capabilities";
import type { ConversationDto } from "@/lib/types";
import { cancelarPorEvento } from "@/server/automatizaciones/programados";
import { businessTimezone } from "@/server/analytics/period";
import { finDePausa, type DuracionPausa } from "@/server/inbox/reactivacion";
import { aFecha, esperaConVentana, esperaDesdeSql } from "@/server/inbox/esperando";
import type { EsperaDto } from "@/lib/esperando";

/**
 * 018 — El anuncio de origen viaja con la conversación. La llave única
 * (organización, conversación) garantiza a lo más una fila por renglón, así
 * que el LEFT JOIN no multiplica la lista.
 */
const anuncioDeLaConversacion = and(
  eq(schema.adAttribution.organizationId, schema.conversation.organizationId),
  eq(schema.adAttribution.conversationId, schema.conversation.id)
);

const anuncioDeLista = {
  id: schema.adAttribution.id,
  headline: schema.adAttribution.headline,
  sourceId: schema.adAttribution.sourceId,
  sourceType: schema.adAttribution.sourceType,
};

function aAnuncioDeLista(
  fila: {
    id: string | null;
    headline: string | null;
    sourceId: string | null;
    sourceType: string | null;
  } | null
): ConversationDto["anuncio"] {
  // Sin fila, drizzle devuelve el objeto con todo en null (o null a secas).
  if (!fila?.id) return null;
  return {
    headline: fila.headline,
    sourceId: fila.sourceId,
    sourceType: fila.sourceType,
  };
}

export async function listConversations(
  organizationId: string,
  since?: Date,
  /** 077 — La hora con la que se decide quién espera a una persona. */
  ahora: Date = new Date()
): Promise<ConversationDto[]> {
  const db = getDb();
  // 064 — `organization_id` primero: es la primera columna de
  // `message_org_conv_idx`. Sin ella Postgres recorre TODOS los mensajes por
  // cada conversación de la lista (segundos con unas decenas de miles).
  const previewSql = sql<string | null>`(
    select case
      -- #196: lo borrado no se asoma en la lista, como en WhatsApp.
      when m.deleted_at is not null then '🚫 Mensaje eliminado'
      else coalesce(m.text, m.type)
    end
    from message m
    where m.organization_id = ${schema.conversation.organizationId}
      and m.conversation_id = ${schema.conversation.id}
    order by m.created_at desc
    limit 1
  )`;
  const stageSql = sql<string | null>`(
    select s.name from lead l
    join pipeline_stage s on s.id = l.stage_id
    where l.contact_id = ${schema.contact.id}
    limit 1
  )`;

  const rows = await db
    .select({
      conversation: schema.conversation,
      contact: schema.contact,
      preview: previewSql,
      stageName: stageSql,
      anuncio: anuncioDeLista,
      // 077: desde cuándo espera a una persona. Las subconsultas solo corren
      // para las que pueden estar esperando: las demás cortan en el `case`.
      esperaDesde: esperaDesdeSql({ ahora }),
    })
    .from(schema.conversation)
    .innerJoin(
      schema.contact,
      eq(schema.conversation.contactId, schema.contact.id)
    )
    .leftJoin(schema.adAttribution, anuncioDeLaConversacion)
    .where(
      scoped(
        schema.conversation.organizationId,
        organizationId,
        eq(schema.conversation.isTest, false),
        since ? gt(schema.conversation.updatedAt, since) : undefined
      )
    )
    .orderBy(desc(sql`coalesce(${schema.conversation.lastMessageAt}, ${schema.conversation.createdAt})`));

  return rows.map((r) =>
    serializeConversation(
      r.conversation,
      r.contact,
      r.preview,
      r.stageName,
      aAnuncioDeLista(r.anuncio),
      esperaConVentana(r.conversation, aFecha(r.esperaDesde), { ahora })
    )
  );
}

export async function getConversation(
  organizationId: string,
  conversationId: string
) {
  const db = getDb();
  const rows = await db
    .select({
      conversation: schema.conversation,
      contact: schema.contact,
      anuncio: anuncioDeLista,
    })
    .from(schema.conversation)
    .innerJoin(
      schema.contact,
      eq(schema.conversation.contactId, schema.contact.id)
    )
    .leftJoin(schema.adAttribution, anuncioDeLaConversacion)
    .where(
      scoped(
        schema.conversation.organizationId,
        organizationId,
        eq(schema.conversation.id, conversationId)
      )
    )
    .limit(1);
  const row = rows[0];
  return row ? { ...row, anuncio: aAnuncioDeLista(row.anuncio) } : null;
}

export async function listMessages(
  organizationId: string,
  conversationId: string,
  since?: Date
) {
  const db = getDb();
  return db
    .select({ message: schema.message, media: schema.mediaAsset })
    .from(schema.message)
    .leftJoin(
      schema.mediaAsset,
      eq(schema.message.mediaAssetId, schema.mediaAsset.id)
    )
    .where(
      scoped(
        schema.message.organizationId,
        organizationId,
        eq(schema.message.conversationId, conversationId),
        since ? gt(schema.message.createdAt, since) : undefined
      )
    )
    .orderBy(schema.message.createdAt);
}

export function serializeConversation(
  c: typeof schema.conversation.$inferSelect,
  contact: typeof schema.contact.$inferSelect,
  preview: string | null = null,
  stageName: string | null = null,
  anuncio: ConversationDto["anuncio"] = null,
  /**
   * 077 — Solo la lista lo calcula (`listConversations`). Quien serializa una
   * sola conversación (el PATCH) lo deja en null: la Bandeja relee la lista
   * con el evento que publica.
   */
  espera: EsperaDto | null = null
): ConversationDto {
  const caps = capabilitiesFor(c.channel);
  // 024: la extensión humana solo existe en los canales que la declaran.
  const reply =
    caps.humanAgentWindowMs !== null
      ? replyWindow(c.channel, c.lastInboundAt)
      : null;
  return {
    id: c.id,
    channel: c.channel,
    contact: { id: contact.id, name: contact.name, phone: contact.phone },
    stageName,
    aiEnabled: c.aiEnabled,
    handoffAt: c.handoffAt?.toISOString() ?? null,
    aiPausedUntil: c.aiPausedUntil?.toISOString() ?? null,
    handoffReason: c.handoffReason,
    lastInboundAt: c.lastInboundAt?.toISOString() ?? null,
    lastMessageAt: c.lastMessageAt?.toISOString() ?? null,
    unreadCount: c.unreadCount,
    // 022: la ventana es la del canal (48 h en TikTok, 24 en los demás).
    windowOpen: isWindowOpen(c.lastInboundAt, new Date(), windowMsFor(c.channel)),
    windowRemainingMs: windowRemainingMs(
      c.lastInboundAt,
      new Date(),
      windowMsFor(c.channel)
    ),
    humanWindow: reply
      ? { open: reply.humanAgentTag, remainingMs: reply.humanAgentTag ? reply.operatorRemainingMs : 0 }
      : null,
    composer: {
      media: caps.outboundMedia,
      structured: caps.structuredMessages,
      // 039: la UI solo ofrece «Responder» donde el canal cita.
      quoteReply: caps.quoteReplies,
    },
    preview,
    espera,
    anuncio,
  };
}

export async function updateConversation(
  organizationId: string,
  conversationId: string,
  patch: {
    aiEnabled?: boolean;
    reactivate?: boolean;
    markRead?: boolean;
    /** 076 — Cuánto dura la pausa al apagar la IA. Sin él, indefinida. */
    pauseFor?: DuracionPausa;
  }
) {
  const db = getDb();
  const set: Record<string, unknown> = { updatedAt: new Date() };
  if (patch.aiEnabled !== undefined) {
    set.aiEnabled = patch.aiEnabled;
    // «Hasta mañana» es en la zona del negocio: la de su agenda.
    set.aiPausedUntil = patch.aiEnabled
      ? null
      : patch.pauseFor && patch.pauseFor !== "indefinida"
        ? finDePausa(patch.pauseFor, await businessTimezone(organizationId))
        : null;
    // 085: la pausa a mano se distingue del traspaso; encima de ella no
    // escribe ninguna automatización.
    set.aiPausedByHandAt = patch.aiEnabled ? null : new Date();
  }
  if (patch.reactivate) {
    set.handoffAt = null;
    set.handoffReason = null;
    set.aiEnabled = patch.aiEnabled ?? true;
    set.aiPausedUntil = null;
    set.aiPausedByHandAt = set.aiEnabled ? null : (set.aiPausedByHandAt ?? new Date());
  }
  if (patch.markRead) set.unreadCount = 0;

  const updated = await db
    .update(schema.conversation)
    .set(set)
    .where(
      and(
        eq(schema.conversation.organizationId, organizationId),
        eq(schema.conversation.id, conversationId)
      )
    )
    .returning();
  // 085: apagar la IA sin fecha es «déjenlo en paz»: lo programado se cancela ya,
  // para que la Bandeja no anuncie un mensaje que no va a salir.
  if (updated[0] && patch.aiEnabled === false && !updated[0].aiPausedUntil) {
    await cancelarPorEvento(organizationId, conversationId, "pausa_manual");
  }
  return updated[0] ?? null;
}
