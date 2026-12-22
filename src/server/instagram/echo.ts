import { and, eq, gt, inArray, sql } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { newId } from "@/lib/db/ids";
import { scoped } from "@/lib/db/tenant";
import { publish } from "@/server/events/bus";
import { getOrCreateContactByIdentity, IG_PREFIX } from "@/server/inbox/identity";
import { attachMediaAsset, getOrCreateConversation, mediaRemota, serializeMessage } from "@/server/inbox/ingest";
import { pausarIaPorRespuestaManual } from "@/server/inbox/pausa-manual";
import type { InboundPart } from "@/server/inbox/remote-media";
import { bloquearConversacionInstagram } from "./conversation-lock";

/** Un eco firmado de Meta directo, para el destinatario de la salida. */
export async function ingerirEcoInstagram(input: {
  organizationId: string;
  recipientId: string;
  mid: string;
  at: Date;
  partes: readonly InboundPart[];
}) {
  const { organizationId, recipientId, mid, at, partes } = input;
  const db = getDb();
  const identity = `${IG_PREFIX}${recipientId}`;
  const contactTable = schema.contact;
  // Un eco propio o repetido tampoco debe desarchivar un contacto.
  const [encontrado] = await db.select({ id: contactTable.id }).from(contactTable).where(scoped(
    contactTable.organizationId, organizationId,
    and(eq(contactTable.channel, "instagram"), eq(contactTable.waIdentity, identity))
  )).limit(1);
  const contact = encontrado ?? (await getOrCreateContactByIdentity(organizationId, {
    identity,
    channel: "instagram",
    phone: null,
    waUserId: null,
    profileName: null,
  })).contact;
  const { id: conversationId } = await getOrCreateConversation(organizationId, contact.id, { channel: "instagram" });
  const mensajes = await db.transaction(async (tx) => {
    const conversation = await bloquearConversacionInstagram(tx, organizationId, conversationId);
    if (!conversation) return [];

    const m = schema.message;
    const prefijo = `ig_${mid}`;
    // Vocero guarda el MID crudo que devuelve Graph. Los ecos se prefijan
    // igual que los entrantes. Comprobar ambos bajo el bloqueo común permite
    // descartar un eco propio que llegó antes de la respuesta de Graph.
    const [existente] = await tx.select({ id: m.id }).from(m).where(scoped(m.organizationId, organizationId, and(
      eq(m.conversationId, conversationId), eq(m.direction, "out"), inArray(m.waMessageId, [mid, prefijo])
    ))).limit(1);
    if (existente) return [];

    const insertados = await tx.insert(m).values(partes.map((parte) => ({
      id: newId("message"),
      organizationId,
      conversationId,
      waMessageId: `${prefijo}${parte.idSuffix}`,
      direction: "out" as const,
      type: parte.type,
      text: parte.text,
      status: "sent" as const,
      aiGenerated: false,
      origin: "manual" as const,
      waTimestamp: at,
    }))).onConflictDoNothing({ target: m.waMessageId }).returning();
    if (!insertados.length) return [];

    const c = schema.conversation;
    await tx.update(c).set({
      lastMessageAt: sql`greatest(${c.lastMessageAt}, ${at.toISOString()}::timestamp)`,
      updatedAt: new Date(),
    }).where(scoped(c.organizationId, organizationId, eq(c.id, conversationId)));

    // Un eco anterior a una vuelta registrada es historial. La marca de la
    // última salida y la expiración de una pausa siguen siendo monotónicas.
    const v = schema.iaVuelta;
    const [vueltaPosterior] = await tx.select({ id: v.id }).from(v).where(scoped(v.organizationId, organizationId, and(
      eq(v.conversationId, conversationId), gt(v.occurredAt, at)
    ))).limit(1);
    if (!vueltaPosterior && (!conversation.lastTeamOutAt || at >= conversation.lastTeamOutAt)) {
      await pausarIaPorRespuestaManual(organizationId, conversationId, at, { db: tx, handoffAt: at });
    }
    return insertados;
  });

  for (const mensaje of mensajes) {
    const media = partes.find((parte) => mensaje.waMessageId === `ig_${mid}${parte.idSuffix}`)?.media;
    const asset = media ? await attachMediaAsset(organizationId, mensaje.id, mediaRemota(media)) : null;
    publish(organizationId, {
      type: "message.new",
      data: { conversationId, message: serializeMessage(mensaje, asset) },
    });
  }
  if (mensajes.length) publish(organizationId, {
    type: "conversation.updated",
    data: { conversation: { id: conversationId } },
  });
}
