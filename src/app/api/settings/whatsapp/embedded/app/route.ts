import { z } from "zod";
import { apiError, parseBody, withAuth } from "@/lib/api";
import { canConfigure } from "@/lib/auth/roles";
import type { SessionContext } from "@/lib/auth/session";
import { checkRateLimit } from "@/lib/rate-limit";
import {
  guardarAppEmbebida,
  MetaAppError,
  quitarAppEmbebida,
  resolverAppEmbebida,
} from "@/server/whatsapp/meta-app";
import { mismoOrigen } from "@/server/whatsapp/mismo-origen";

/**
 * 081 — La app de Meta de «Conectar con Meta», desde Ajustes → WhatsApp.
 *
 * PUT    → guarda App ID + Configuration ID + App Secret (cifrado). Meta
 *          verifica App ID + secreto: si los rechaza, 422 y nada cambia; si
 *          no responde, se guarda con `verified: false`.
 * DELETE → quita la app guardada; vuelve el respaldo del entorno, si lo hay.
 *
 * Solo quien configura la instancia, desde el mismo origen y con límite de
 * tasa (cada PUT le pregunta a Meta). Ni la respuesta ni los logs llevan el
 * secreto.
 */
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

const numerico = (campo: string) =>
  z
    .string()
    .trim()
    .regex(/^\d{1,32}$/, `${campo} son solo números.`);

const putSchema = z.object({
  appId: numerico("El App ID"),
  configId: numerico("El Configuration ID"),
  /** Vacío o ausente: se conserva el guardado (solo con el mismo App ID). */
  appSecret: z.string().trim().max(256).optional().nullable(),
});

function puerta(session: SessionContext, req: Request) {
  if (!canConfigure(session.role)) {
    return apiError(403, "forbidden", "Solo quien administra la cuenta puede configurar la app de Meta.");
  }
  if (!mismoOrigen(req)) return apiError(403, "invalid_origin", "Origen no autorizado.");
  if (
    !checkRateLimit(`embedded-app:${session.organizationId}:${session.userId}`, {
      max: 10,
      windowMs: 60_000,
    }).allowed
  ) {
    return apiError(429, "rate_limit", "Espera un minuto antes de volver a intentarlo.");
  }
  return null;
}

export const PUT = withAuth(async (session, req: Request) => {
  const cerrada = puerta(session, req);
  if (cerrada) return cerrada;
  const body = await parseBody(req, putSchema);
  if (!body.ok) return body.response;
  try {
    const r = await guardarAppEmbebida({
      organizationId: session.organizationId,
      appId: body.data.appId,
      configId: body.data.configId,
      secret: body.data.appSecret ?? null,
    });
    return Response.json(r, { headers: NO_STORE });
  } catch (err) {
    if (err instanceof MetaAppError) return apiError(422, err.code, err.message);
    console.error("[embedded-app] fallo no controlado al guardar");
    return apiError(503, "save_failed", "No pudimos guardar la app. Inténtalo de nuevo.");
  }
});

export const DELETE = withAuth(async (session, req: Request) => {
  const cerrada = puerta(session, req);
  if (cerrada) return cerrada;
  await quitarAppEmbebida(session.organizationId);
  const { publica } = await resolverAppEmbebida(session.organizationId);
  return Response.json({ app: publica }, { headers: NO_STORE });
});
