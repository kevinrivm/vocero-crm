import { eq } from "drizzle-orm";
import { z } from "zod";
import { mockGuard } from "@/lib/dev-guard";
import { apiError, parseBody } from "@/lib/api";
import { getDb, schema } from "@/lib/db";
import { getCredentialsByOrg } from "@/server/whatsapp/credentials";
import {
  buildStatusPayload,
  deliverToWebhook,
} from "@/server/dev/wa-mock-inbound";

export const dynamic = "force-dynamic";

const bodySchema = z.object({
  waMessageId: z.string().min(1),
  status: z.enum(["sent", "delivered", "read", "failed"]),
  /** Reproduce el `errors[]` que Meta adjunta a los `failed`. */
  errorCode: z.number().int().optional(),
  errorMessage: z.string().optional(),
});

export async function POST(req: Request) {
  const guard = mockGuard();
  if (guard) return guard;

  const body = await parseBody(req, bodySchema);
  if (!body.ok) return body.response;

  // Resolver el número desde el mensaje (el payload real lleva metadata).
  const db = getDb();
  const rows = await db
    .select({ organizationId: schema.message.organizationId })
    .from(schema.message)
    .where(eq(schema.message.waMessageId, body.data.waMessageId))
    .limit(1);
  // 086 — O desde un aviso al equipo, que no es un mensaje de la Bandeja.
  const avisos = rows[0]
    ? []
    : await db
        .select({ organizationId: schema.teamAlert.organizationId })
        .from(schema.teamAlert)
        .where(eq(schema.teamAlert.waMessageId, body.data.waMessageId))
        .limit(1);
  const dueno = rows[0] ?? avisos[0];
  if (!dueno) return apiError(404, "not_found", "Mensaje no encontrado");

  const creds = await getCredentialsByOrg(dueno.organizationId);
  if (!creds) return apiError(409, "not_connected", "Sin número conectado");

  const payload = buildStatusPayload({
    wabaId: creds.wabaId,
    phoneNumberId: creds.phoneNumberId,
    waMessageId: body.data.waMessageId,
    status: body.data.status,
    errorCode: body.data.errorCode,
    errorMessage: body.data.errorMessage,
  });
  const res = await deliverToWebhook(payload);
  return res.ok
    ? Response.json({ delivered: true })
    : apiError(502, "webhook_error", `El webhook respondió ${res.status}`);
}
