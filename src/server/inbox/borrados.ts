import { and, eq, isNull } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { scoped } from "@/lib/db/tenant";
import { publish } from "@/server/events/bus";
import { resolveIdentity } from "@/server/inbox/identity";
import type { WebhookMessage, WebhookValue } from "@/server/inbox/webhook";

/**
 * #196 — Mensajes borrados en WhatsApp (`type: "revoke"`, coexistencia).
 *
 * Un borrado no es un mensaje nuevo: marca el que ya está (`deletedAt`) y
 * avisa en vivo (`message.deleted`). La bandeja deja de enseñar el contenido,
 * como WhatsApp, pero el renglón se queda: el equipo puede abrir el original
 * (pudo haberlo leído y contestado). No cuenta como no leído, no abre ni
 * renueva la ventana de 24 h, no despierta al cerebro y JAMÁS crea un mensaje
 * vacío. Jamás lanza: un borrado raro no tumba el webhook.
 *
 * Meta lo manda con un id NUEVO y `revoke.original_message_id` = el `wamid`
 * borrado. Llega cuando el cliente borra (webhook `messages`) o cuando alguien
 * del negocio borra desde el teléfono un mensaje suyo (eco).
 */

export type Borrado = {
  /** `wamid` del mensaje borrado. */
  originalId: string;
  /** Hora del borrado según Meta. */
  fecha: Date;
};

/** Lee el evento de borrado. null si le falta el mensaje original. Pura. */
export function extraerBorrado(msg: WebhookMessage): Borrado | null {
  if (msg.type !== "revoke") return null;
  const originalId = msg.revoke?.original_message_id;
  if (!originalId) return null;
  const n = Number(msg.timestamp);
  const fecha = Number.isFinite(n) && n > 0 ? new Date(n * 1000) : new Date();
  return { originalId, fecha };
}

/**
 * Aplica un borrado del cliente (webhook `messages`) o del negocio desde el
 * teléfono (eco). `quien` decide qué mensajes puede tocar: el cliente solo
 * sus entrantes, el negocio solo sus salientes. Siempre dentro de la
 * organización que resolvió el número y en conversaciones de WhatsApp.
 * Repetir el mismo borrado no cambia nada.
 */
export async function registrarBorradoWhatsApp(
  organizationId: string,
  msg: WebhookMessage,
  quien: { tipo: "cliente"; contacts: WebhookValue["contacts"] } | { tipo: "negocio" }
): Promise<void> {
  try {
    const borrado = extraerBorrado(msg);
    if (!borrado) {
      console.warn(`[borrados] borrado ${msg.id} sin mensaje original: ignorado`);
      return;
    }
    const db = getDb();
    const [fila] = await db
      .select({
        message: schema.message,
        conversation: schema.conversation,
        contact: schema.contact,
      })
      .from(schema.message)
      .innerJoin(
        schema.conversation,
        and(
          eq(schema.conversation.organizationId, schema.message.organizationId),
          eq(schema.conversation.id, schema.message.conversationId)
        )
      )
      .innerJoin(
        schema.contact,
        and(
          eq(schema.contact.organizationId, schema.conversation.organizationId),
          eq(schema.contact.id, schema.conversation.contactId)
        )
      )
      .where(
        scoped(
          schema.message.organizationId,
          organizationId,
          and(
            eq(schema.message.waMessageId, borrado.originalId),
            eq(schema.conversation.channel, "whatsapp")
          )
        )
      )
      .limit(1);
    if (!fila) {
      // Anterior al CRM, de otra línea o de otra organización: nada que marcar.
      console.log(`[borrados] borrado ${msg.id} de un mensaje que no está en el CRM: ignorado`);
      return;
    }

    if (quien.tipo === "cliente") {
      const id = resolveIdentity(msg, quien.contacts);
      const esElAutor =
        fila.message.direction === "in" &&
        !!id &&
        (id.identity === fila.contact.waIdentity ||
          (!!id.phone && id.phone === fila.contact.phone) ||
          (!!id.waUserId && id.waUserId === fila.contact.waUserId));
      if (!esElAutor) {
        console.warn(`[borrados] borrado ${msg.id} de alguien que no es el autor: ignorado`);
        return;
      }
    } else if (fila.message.direction !== "out") {
      console.warn(`[borrados] eco de borrado ${msg.id} sobre un mensaje del cliente: ignorado`);
      return;
    }

    if (fila.message.deletedAt) return; // ya estaba borrado: Meta repitió el evento

    const [marcado] = await db
      .update(schema.message)
      .set({ deletedAt: borrado.fecha })
      .where(
        scoped(
          schema.message.organizationId,
          organizationId,
          and(eq(schema.message.id, fila.message.id), isNull(schema.message.deletedAt))
        )
      )
      .returning({ id: schema.message.id });
    if (!marcado) return; // otro evento igual llegó primero

    publish(organizationId, {
      type: "message.deleted",
      data: {
        conversationId: fila.conversation.id,
        messageId: fila.message.id,
        deletedAt: borrado.fecha.toISOString(),
      },
    });
  } catch (err) {
    console.error(`[borrados] no se pudo registrar el borrado ${msg.id}:`, err);
  }
}
