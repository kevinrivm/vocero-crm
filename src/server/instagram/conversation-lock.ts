import { and, eq } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import { scoped } from "@/lib/db/tenant";

/** Ordena la recepción del eco y el envío directo que devuelve su MID. */
export async function bloquearConversacionInstagram(
  tx: Pick<ReturnType<typeof getDb>, "select">,
  organizationId: string,
  conversationId: string
) {
  const c = schema.conversation;
  const [conversation] = await tx
    .select()
    .from(c)
    .where(scoped(c.organizationId, organizationId, and(
      eq(c.id, conversationId), eq(c.channel, "instagram"), eq(c.isTest, false)
    )))
    .for("update");
  return conversation;
}
