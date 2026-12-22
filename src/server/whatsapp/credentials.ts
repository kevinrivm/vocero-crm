import { eq, or, sql } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { newId } from "@/lib/db/ids";
import { decryptSecret, encryptSecret } from "@/lib/crypto";
import { scoped } from "@/lib/db/tenant";

export type Credentials = {
  id: string;
  organizationId: string;
  /** La Cuenta de WhatsApp (la del número). */
  wabaId: string;
  /** 065 — La Cuenta de mensajes (plantillas y pago), si se conoce. */
  messagingAccountId: string | null;
  phoneNumberId: string;
  displayPhoneNumber: string | null;
  verifiedName: string | null;
  status: "connected" | "reconnect_required";
  /** 082 — El número vive también en la app WhatsApp Business (coexistencia). */
  coexistence: boolean;
  token: string;
};

type Row = typeof schema.metaCredentials.$inferSelect;

function toCredentials(row: Row): Credentials {
  return {
    id: row.id,
    organizationId: row.organizationId,
    wabaId: row.wabaId,
    messagingAccountId: row.messagingAccountId,
    phoneNumberId: row.phoneNumberId,
    displayPhoneNumber: row.displayPhoneNumber,
    verifiedName: row.verifiedName,
    status: row.status,
    coexistence: row.coexistence,
    token: decryptSecret({
      cipher: row.tokenCipher,
      iv: row.tokenIv,
      tag: row.tokenTag,
    }),
  };
}

/** Resuelve la conexión por phone_number_id (enrutamiento del webhook). */
export async function getCredentialsByPhoneNumberId(
  phoneNumberId: string
): Promise<Credentials | null> {
  const db = getDb();
  const rows = await db
    .select()
    .from(schema.metaCredentials)
    .where(eq(schema.metaCredentials.phoneNumberId, phoneNumberId))
    .limit(1);
  return rows[0] ? toCredentials(rows[0]) : null;
}

/**
 * La cuenta donde viven las plantillas: la de mensajes si se conoce (065);
 * si no, la de WhatsApp, como antes del split de 2026.
 */
export function cuentaDePlantillas(
  creds: Pick<Credentials, "wabaId" | "messagingAccountId">
): string {
  return creds.messagingAccountId || creds.wabaId;
}

/**
 * Resuelve la conexión por el `entry.id` de un evento a nivel cuenta (ej.
 * plantillas). 065: puede venir de la Cuenta de WhatsApp o de la de mensajes.
 */
export async function getCredentialsByWabaId(
  wabaId: string
): Promise<Credentials | null> {
  const db = getDb();
  const rows = await db
    .select()
    .from(schema.metaCredentials)
    .where(
      or(
        eq(schema.metaCredentials.wabaId, wabaId),
        eq(schema.metaCredentials.messagingAccountId, wabaId)
      )
    )
    .limit(1);
  return rows[0] ? toCredentials(rows[0]) : null;
}

/**
 * 082 — Las conexiones de una Cuenta de WhatsApp, sin descifrar el token
 * (los avisos de `account_update` solo necesitan saber a quién pausar).
 */
export async function conexionesDeWaba(wabaId: string): Promise<
  {
    organizationId: string;
    displayPhoneNumber: string | null;
    coexistence: boolean;
  }[]
> {
  const db = getDb();
  return db
    .select({
      organizationId: schema.metaCredentials.organizationId,
      displayPhoneNumber: schema.metaCredentials.displayPhoneNumber,
      coexistence: schema.metaCredentials.coexistence,
    })
    .from(schema.metaCredentials)
    .where(eq(schema.metaCredentials.wabaId, wabaId));
}

export async function getCredentialsByOrg(
  organizationId: string
): Promise<Credentials | null> {
  const db = getDb();
  const rows = await db
    .select()
    .from(schema.metaCredentials)
    .where(scoped(schema.metaCredentials.organizationId, organizationId))
    .limit(1);
  return rows[0] ? toCredentials(rows[0]) : null;
}

export async function saveCredentials(input: {
  organizationId: string;
  wabaId: string;
  /** 065 — `undefined` conserva la guardada; `null` la borra. */
  messagingAccountId?: string | null;
  phoneNumberId: string;
  token: string;
  displayPhoneNumber?: string | null;
  verifiedName?: string | null;
  /**
   * 082 — Coexistencia. El alta embebida la manda siempre (true o false).
   * `undefined` (guardar a mano): se conserva solo si es el mismo número,
   * porque renovar el token no cambia dónde vive; otro número la apaga.
   */
  coexistence?: boolean;
}): Promise<void> {
  const db = getDb();
  const enc = encryptSecret(input.token);
  const t = schema.metaCredentials;
  const coexistence =
    input.coexistence ??
    sql<boolean>`(${t.phoneNumberId} = ${input.phoneNumberId} and ${t.coexistence})`;
  await db
    .insert(schema.metaCredentials)
    .values({
      id: newId("credentials"),
      organizationId: input.organizationId,
      wabaId: input.wabaId,
      messagingAccountId: input.messagingAccountId ?? null,
      phoneNumberId: input.phoneNumberId,
      displayPhoneNumber: input.displayPhoneNumber ?? null,
      verifiedName: input.verifiedName ?? null,
      tokenCipher: enc.cipher,
      tokenIv: enc.iv,
      tokenTag: enc.tag,
      status: "connected",
      coexistence: input.coexistence ?? false,
    })
    .onConflictDoUpdate({
      target: [schema.metaCredentials.organizationId],
      set: {
        wabaId: input.wabaId,
        ...(input.messagingAccountId !== undefined
          ? { messagingAccountId: input.messagingAccountId }
          : {}),
        phoneNumberId: input.phoneNumberId,
        displayPhoneNumber: input.displayPhoneNumber ?? null,
        verifiedName: input.verifiedName ?? null,
        tokenCipher: enc.cipher,
        tokenIv: enc.iv,
        tokenTag: enc.tag,
        status: "connected",
        coexistence,
        updatedAt: new Date(),
      },
    });
}

/**
 * Desconectar el número: borra las credenciales cifradas de la organización.
 *
 * No toca conversaciones, contactos ni leads — son de la organización, no de
 * la conexión. Idempotente: sin fila, no hay nada que borrar.
 */
export async function desconectarCanal(organizationId: string): Promise<void> {
  const db = getDb();
  await db
    .delete(schema.metaCredentials)
    .where(scoped(schema.metaCredentials.organizationId, organizationId));
}

/** Marca la conexión como vencida (token inválido detectado en runtime). */
export async function markReconnectRequired(
  organizationId: string
): Promise<void> {
  const db = getDb();
  await db
    .update(schema.metaCredentials)
    .set({ status: "reconnect_required", updatedAt: new Date() })
    .where(scoped(schema.metaCredentials.organizationId, organizationId));
}

/** Últimos 4 caracteres del token para mostrar en UI (jamás el token). */
export function tokenLast4(token: string): string {
  return token.slice(-4);
}
