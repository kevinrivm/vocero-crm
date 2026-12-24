import { apiError } from "@/lib/api";
import { checkRateLimit } from "@/lib/rate-limit";
import { withAvisosAuth } from "@/server/avisos-equipo/auth";
import { AvisosError, mandarPrueba } from "@/server/avisos-equipo/servicio";

export const dynamic = "force-dynamic";

/** 086 — Manda un aviso de prueba a los números guardados. Cada uno se cobra. */
export const POST = withAvisosAuth(async (session) => {
  const limite = checkRateLimit(`avisos-prueba:${session.organizationId}`, { windowMs: 10 * 60_000, max: 5 });
  if (!limite.allowed) return apiError(429, "rate_limited", "Demasiadas pruebas: espera unos minutos");
  try {
    return Response.json({ results: await mandarPrueba(session.organizationId) });
  } catch (err) {
    if (err instanceof AvisosError) return apiError(err.status, err.code, err.message);
    throw err;
  }
});
