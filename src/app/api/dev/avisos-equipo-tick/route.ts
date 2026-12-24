import { mockGuard } from "@/lib/dev-guard";
import { runAvisosEquipo } from "@/server/avisos-equipo/motor";

export const dynamic = "force-dynamic";

/**
 * 086 — Corre UNA vuelta de los avisos al equipo con el
 * `now` que mande el guion (`{ now: ISO }`), para no esperar al barrido de
 * cada minuto. Tras `dev-guard`: 404 incondicional en producción.
 */
export async function POST(req: Request) {
  const off = mockGuard();
  if (off) return off;
  const body = (await req.json().catch(() => ({}))) as { now?: unknown };
  const now = typeof body.now === "string" ? new Date(body.now) : new Date();
  if (Number.isNaN(now.getTime())) return Response.json({ error: "now inválido" }, { status: 422 });
  return Response.json(await runAvisosEquipo(now));
}
