import { mockGuard } from "@/lib/dev-guard";
import { runAutomatizaciones } from "@/server/automatizaciones/motor";

export const dynamic = "force-dynamic";

/**
 * 085 — Corre UNA vuelta de las automatizaciones (juicios y envíos) con el
 * `now` que mande el guion (`{ now: ISO }`), para no esperar al barrido de
 * cada minuto. Tras `dev-guard`: 404 incondicional en producción.
 */
export async function POST(req: Request) {
  const off = mockGuard();
  if (off) return off;
  const body = (await req.json().catch(() => ({}))) as { now?: unknown };
  const now = typeof body.now === "string" ? new Date(body.now) : new Date();
  if (Number.isNaN(now.getTime())) return Response.json({ error: "now inválido" }, { status: 422 });
  return Response.json(await runAutomatizaciones(now));
}
