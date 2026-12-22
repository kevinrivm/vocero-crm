import { z } from "zod";
import { apiError, parseBody, withAuth } from "@/lib/api";
import { canConfigure } from "@/lib/auth/roles";
import { getEnv } from "@/lib/env";
import { checkRateLimit } from "@/lib/rate-limit";
import { completarAltaEmbebida, EmbeddedSignupError } from "@/server/whatsapp/embedded";
import { resolverAppEmbebida } from "@/server/whatsapp/meta-app";
import { dominioPublico, mismoOrigen } from "@/server/whatsapp/mismo-origen";

/**
 * 066 — «Conectar con Meta» (Embedded Signup v4) en Ajustes → WhatsApp.
 *
 * GET  → 081: siempre 200. Si hay app (`ready`), de dónde sale (`source`:
 *        `org` = guardada en Ajustes, `env` = variables del servidor), si
 *        quien pregunta puede usarla y, si puede, lo que necesita el SDK y
 *        la tarjeta (nunca el secreto: solo sus últimos 4, y solo de la
 *        fila).
 * POST → termina el alta con el `code` y los IDs del evento de sesión, con
 *        la app de la organización. Sin app, 404. Solo quien configura la
 *        instancia y desde el mismo origen. 082: `coexistence` cuando Meta
 *        cerró con la variante de la app WhatsApp Business (sin registro ni
 *        PIN; la cuenta y el número pueden faltar).
 *
 * La app se guarda o se quita en `./app` (PUT/DELETE).
 */
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

export const GET = withAuth(async (session) => {
  const { publica } = await resolverAppEmbebida(session.organizationId);
  const canManage = canConfigure(session.role);
  if (!canManage) {
    return Response.json({ ready: Boolean(publica), canManage }, { headers: NO_STORE });
  }
  return Response.json(
    {
      ready: Boolean(publica),
      canManage,
      source: publica?.source ?? null,
      appId: publica?.appId ?? null,
      configId: publica?.configId ?? null,
      appName: publica?.appName ?? null,
      secretLast4: publica?.secretLast4 ?? null,
      verifiedAt: publica?.verifiedAt ?? null,
      graphVersion: getEnv().META_GRAPH_API_VERSION,
      publicDomain: dominioPublico(),
    },
    { headers: NO_STORE }
  );
});

const id = z.string().regex(/^\d{1,32}$/);
const inputSchema = z
  .object({
    code: z.string().min(1).max(4096),
    /** 082 — Nula solo en coexistencia: el servidor la lee de la autorización. */
    wabaId: id.nullable(),
    phoneNumberId: id.nullable(),
    /** El PIN que ya tenía el número; `null` = que el servidor genere uno. */
    pin: z.string().regex(/^\d{6}$/).nullable(),
    /** 082 — Meta cerró con la variante de la app WhatsApp Business. */
    coexistence: z.boolean().default(false),
  })
  .refine((b) => b.coexistence || b.wabaId !== null, {
    message: "Falta la cuenta de WhatsApp",
    path: ["wabaId"],
  });

export const POST = withAuth(async (session, req: Request) => {
  const { app } = await resolverAppEmbebida(session.organizationId);
  if (!app) return new Response(null, { status: 404 });
  if (!canConfigure(session.role)) {
    return apiError(403, "forbidden", "Solo quien administra la cuenta puede conectar WhatsApp.");
  }
  if (!mismoOrigen(req)) return apiError(403, "invalid_origin", "Origen no autorizado.");
  if (
    !checkRateLimit(`embedded:${session.organizationId}:${session.userId}`, {
      max: 10,
      windowMs: 60_000,
    }).allowed
  ) {
    return apiError(429, "rate_limit", "Espera un minuto antes de volver a intentarlo.");
  }
  const body = await parseBody(req, inputSchema);
  if (!body.ok) return body.response;
  try {
    const r = await completarAltaEmbebida({
      organizationId: session.organizationId,
      app,
      ...body.data,
    });
    return Response.json({ connected: true, ...r }, { headers: NO_STORE });
  } catch (err) {
    if (err instanceof EmbeddedSignupError) return apiError(err.status, err.code, err.message);
    // Nunca el error crudo: puede traer el código o el token.
    console.error("[embedded] fallo no controlado en el alta");
    return apiError(
      503,
      "connection_failed",
      "No pudimos guardar la conexión. Repite el proceso; tu conexión anterior se conserva."
    );
  }
});
