/**
 * 085 — Handlers de Automatizaciones, compartidos por la pantalla (`withAuth`)
 * y la API v1 / MCP (`withApiKey`). La diferencia es solo quién se presenta.
 */
import type { SessionContext } from "@/lib/auth/session";
import { apiError } from "@/lib/api";
import * as s from "@/server/automatizaciones/servicio";

type Params = { params: Promise<{ id: string }> };

function responderError(err: unknown): Response {
  if (err instanceof s.AutomatizacionError) return apiError(err.status, err.code, err.message);
  throw err;
}

async function json(req: Request): Promise<unknown> {
  const texto = await req.text().catch(() => "");
  if (!texto.trim()) return {};
  try {
    return JSON.parse(texto);
  } catch {
    return null;
  }
}

const intentar = async (fn: () => Promise<unknown>, status = 200): Promise<Response> => {
  try {
    return Response.json(await fn(), { status });
  } catch (err) {
    return responderError(err);
  }
};

/** GET /automations/catalog */
export const CATALOG = async (session: SessionContext) => intentar(() => s.catalogo(session.organizationId));

/** GET /automations */
export const LIST = async (session: SessionContext) =>
  intentar(async () => ({ automations: await s.listarAutomatizaciones(session.organizationId) }));

/** POST /automations — siempre apagada. */
export const CREATE = async (session: SessionContext, req: Request) =>
  intentar(async () => ({ automation: await s.crearNueva(session.organizationId, await json(req), session.userId) }), 201);

/** GET /automations/{id} */
export const GET_ONE = async (session: SessionContext, _req: Request, ctx: Params) => {
  const { id } = await ctx.params;
  return intentar(async () => ({ automation: await s.leerAutomatizacion(session.organizationId, id) }));
};

/** PATCH /automations/{id} */
export const PATCH = async (session: SessionContext, req: Request, ctx: Params) => {
  const { id } = await ctx.params;
  return intentar(async () => ({ automation: await s.editar(session.organizationId, id, await json(req)) }));
};

/** PATCH por la API v1 y el MCP: solo si está apagada. */
export const PATCH_API = async (session: SessionContext, req: Request, ctx: Params) => {
  const { id } = await ctx.params;
  return intentar(async () => ({
    automation: await s.editar(session.organizationId, id, await json(req), { soloApagada: true }),
  }));
};

/** DELETE /automations/{id} */
export const DELETE = async (session: SessionContext, _req: Request, ctx: Params) => {
  const { id } = await ctx.params;
  return intentar(() => s.borrar(session.organizationId, id));
};

/** POST /automations/{id}/preview — no escribe nada. */
export const PREVIEW = async (session: SessionContext, req: Request, ctx: Params) => {
  const { id } = await ctx.params;
  return intentar(async () => s.vistaPrevia(session.organizationId, id, await json(req)));
};

/** POST /automations/{id}/enable — exige `send` en la API. */
export const ENABLE = async (session: SessionContext, _req: Request, ctx: Params) => {
  const { id } = await ctx.params;
  return intentar(async () => ({ automation: await s.encender(session.organizationId, id, session.userId) }));
};

/** POST /automations/{id}/pause */
export const PAUSE = async (session: SessionContext, req: Request, ctx: Params) => {
  const { id } = await ctx.params;
  return intentar(async () => {
    const { cancelled, ...automation } = await s.apagar(session.organizationId, id, await json(req), session.userId);
    return { automation, cancelled };
  });
};

/** PUT /automations/policy */
export const PUT_POLICY = async (session: SessionContext, req: Request) =>
  intentar(async () => ({ policy: await s.cambiarPolitica(session.organizationId, await json(req)) }));

/** GET /followups */
export const LIST_FOLLOWUPS = async (session: SessionContext, req: Request) => {
  const q = Object.fromEntries(new URL(req.url).searchParams.entries());
  return intentar(async () => ({
    followups: await s.listarSeguimientos(session.organizationId, q),
    timezone: await s.zonaDelNegocio(session.organizationId),
  }));
};

/** POST /followups — uno suelto; exige `send` en la API. */
export const SCHEDULE = async (session: SessionContext, req: Request) =>
  intentar(async () => ({ followup: await s.programarManual(session.organizationId, await json(req), session.userId) }), 201);

/** POST /followups/{id}/cancel */
export const CANCEL_FOLLOWUP = async (session: SessionContext, _req: Request, ctx: Params) => {
  const { id } = await ctx.params;
  return intentar(async () => ({ followup: await s.cancelarSeguimiento(session.organizationId, id, session.userId) }));
};

/** PUT /contacts/{id}/followup-opt-out */
export const OPT_OUT = async (session: SessionContext, req: Request, ctx: Params) => {
  const { id } = await ctx.params;
  return intentar(async () => s.cambiarOptOut(session.organizationId, id, await json(req), session.userId));
};

/** GET /contacts/{id}/followup-opt-out — solo la pantalla (la API lo da en PUT). */
export const GET_OPT_OUT = async (session: SessionContext, _req: Request, ctx: Params) => {
  const { id } = await ctx.params;
  return intentar(() => s.leerOptOut(session.organizationId, id));
};
