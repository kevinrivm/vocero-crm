import { sql } from "drizzle-orm";
import { schema } from "@/lib/db";

/**
 * Un eco nativo puede guardarse después de un entrante que sí le siguió.
 * Para el cerebro cuenta la hora de Meta. La inserción sigue siendo el cursor
 * de sincronización de la bandeja.
 */
export function fechaMensajeParaDespacho(canal?: string) {
  const m = schema.message;
  return canal === "instagram"
    ? sql<Date>`case when ${m.direction} = 'out' and ${m.origin} = 'manual' and left(${m.waMessageId}, 3) = 'ig_'
        then coalesce(${m.waTimestamp}, ${m.createdAt}) else ${m.createdAt} end`.mapWith(m.createdAt)
    : m.createdAt;
}
