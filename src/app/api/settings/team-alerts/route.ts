import { z } from "zod";
import { apiError, parseBody } from "@/lib/api";
import { withAvisosAuth } from "@/server/avisos-equipo/auth";
import { AvisosError, guardarAjustes, vistaDeAjustes } from "@/server/avisos-equipo/servicio";
import { MAX_NUMEROS, normalizarNumero } from "@/server/avisos-equipo/textos";

export const dynamic = "force-dynamic";

/**
 * 086 — Avisos al equipo por WhatsApp. Leerlos también exige poder configurar:
 * trae los teléfonos personales del equipo.
 */
export const GET = withAvisosAuth(async (session) => Response.json(await vistaDeAjustes(session.organizationId)));

const putSchema = z.object({
  enabled: z.boolean(),
  phones: z
    .array(
      z.string().transform((raw, ctx) => {
        const n = normalizarNumero(raw);
        if (n) return n;
        ctx.addIssue({ code: "custom", message: "Escribe el número con código de país" });
        return z.NEVER;
      })
    )
    .max(MAX_NUMEROS)
    .transform((n) => [...new Set(n)]),
  templateId: z.string().min(1).nullable(),
  onHandoff: z.boolean(),
  onWaiting: z.boolean(),
  onBooking: z.boolean(),
  includeExcerpt: z.boolean(),
});

export const PUT = withAvisosAuth(async (session, req: Request) => {
  const body = await parseBody(req, putSchema);
  if (!body.ok) return body.response;
  try {
    await guardarAjustes(session.organizationId, body.data);
  } catch (err) {
    if (err instanceof AvisosError) return apiError(err.status, err.code, err.message);
    throw err;
  }
  return Response.json(await vistaDeAjustes(session.organizationId));
});
