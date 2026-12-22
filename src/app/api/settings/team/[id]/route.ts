import { eq, ne } from "drizzle-orm";
import { z } from "zod";
import { apiError, parseBody, withAuth } from "@/lib/api";
import { getDb, schema } from "@/lib/db";
import { scoped } from "@/lib/db/tenant";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

// `owner` no está: el rol de propietario no se da por aquí.
const patchSchema = z.object({ role: z.enum(["admin", "member"]) });

/**
 * Nombra o quita un administrador. Solo el propietario, y nunca sobre un
 * propietario (tampoco sobre sí mismo). El cambio vale desde la siguiente
 * petición de esa persona: el rol se lee de la membresía en cada una
 * (`requireSession` con cookie, `rolVigente` con llave u OAuth).
 */
export const PATCH = withAuth(async (session, req: Request, ctx: Params) => {
  if (session.role !== "owner") {
    return apiError(403, "forbidden", "Solo el propietario puede cambiar roles");
  }
  const body = await parseBody(req, patchSchema);
  if (!body.ok) return body.response;

  const { id } = await ctx.params;
  const db = getDb();
  const esta = eq(schema.member.id, id);
  // La condición del rol va en el UPDATE para que no haya hueco entre mirar y cambiar.
  const [cambiado] = await db
    .update(schema.member)
    .set({ role: body.data.role })
    .where(scoped(schema.member.organizationId, session.organizationId, esta, ne(schema.member.role, "owner")))
    .returning({ id: schema.member.id, role: schema.member.role });
  if (cambiado) return Response.json({ member: cambiado });

  const [propietario] = await db
    .select({ id: schema.member.id })
    .from(schema.member)
    .where(scoped(schema.member.organizationId, session.organizationId, esta))
    .limit(1);
  return propietario
    ? apiError(409, "owner_role", "El rol del propietario no se puede cambiar")
    : apiError(404, "not_found", "Esa persona no está en tu equipo");
});
