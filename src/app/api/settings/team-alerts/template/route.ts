import { apiError } from "@/lib/api";
import { withAvisosAuth } from "@/server/avisos-equipo/auth";
import { crearPlantilla } from "@/server/avisos-equipo/servicio";
import { TemplateError, templateErrorStatus } from "@/server/whatsapp/templates";

export const dynamic = "force-dynamic";

/** 086 — Crea en Meta la plantilla de los avisos y la deja elegida. */
export const POST = withAvisosAuth(async (session) => {
  try {
    return Response.json({ template: await crearPlantilla(session.organizationId) }, { status: 201 });
  } catch (err) {
    if (err instanceof TemplateError) return apiError(templateErrorStatus(err), err.code, err.message);
    throw err;
  }
});
