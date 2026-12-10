import { z } from "zod";
import { mockGuard } from "@/lib/dev-guard";
import { parseBody } from "@/lib/api";
import { getWaMockState } from "@/server/dev/wa-mock-state";

export const dynamic = "force-dynamic";

const bodySchema = z.object({
  /** La WABA que el cliente «compartió» en la ventana de Meta. */
  wabaId: z.string().regex(/^\d+$/).optional(),
  numeros: z
    .array(
      z.object({
        id: z.string().regex(/^\d+$/),
        display_phone_number: z.string().min(1),
        verified_name: z.string().default("Negocio de prueba"),
        status: z.string().default("PENDING"),
        platform_type: z.string().optional(),
        /** 082 — El número vive en la app WhatsApp Business. */
        is_on_biz_app: z.boolean().optional(),
      })
    )
    .max(20)
    .default([]),
  /** 081 — Una app de Meta que «existe»: su App ID, secreto y nombre. */
  app: z
    .object({ appId: z.string().regex(/^\d+$/), secret: z.string().min(1), name: z.string().min(1) })
    .optional(),
  /**
   * 082 — Las cuentas que `debug_token` dice que se autorizaron. Sin el campo,
   * la WABA sembrada (si la hay).
   */
  cuentasAutorizadas: z.array(z.string().regex(/^\d+$/)).max(5).optional(),
});

/**
 * 066 — Siembra los números de una WABA, como si el cliente acabara de
 * pasar por la ventana de Embedded Signup, para que el self-test canjee un
 * `code`, resuelva el número y lo registre sin una cuenta real. 081: también
 * siembra una app de Meta (la que el dueño guarda en Ajustes).
 */
export async function POST(req: Request) {
  const guard = mockGuard();
  if (guard) return guard;
  const body = await parseBody(req, bodySchema);
  if (!body.ok) return body.response;
  const state = getWaMockState();
  if (body.data.cuentasAutorizadas) state.cuentasAutorizadas = body.data.cuentasAutorizadas;
  else if (body.data.wabaId) state.cuentasAutorizadas = [body.data.wabaId];
  if (body.data.wabaId) {
    state.wabaNumbers[body.data.wabaId] = body.data.numeros.map((n) => ({
      ...n,
      verified_name: n.verified_name ?? "Negocio de prueba",
      status: n.status ?? "PENDING",
    }));
  }
  if (body.data.app) {
    state.apps[body.data.app.appId] = { secret: body.data.app.secret, name: body.data.app.name };
  }
  return Response.json({ ok: true });
}

/** Lo que el arnés comprueba: con qué PIN se registró cada número. */
export async function GET() {
  const guard = mockGuard();
  if (guard) return guard;
  const state = getWaMockState();
  return Response.json({ registrations: state.registrations, wabaNumbers: state.wabaNumbers });
}
