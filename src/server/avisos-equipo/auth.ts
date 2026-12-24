import { withConfigAuth } from "@/lib/api-config";
import type { SessionContext } from "@/lib/auth/session";
import { soloConAvisosEquipo } from "./flag";

/** Rutas de Ajustes → Avisos: 404 sin la bandera, y solo para quien puede configurar. */
export function withAvisosAuth<Args extends unknown[]>(
  handler: (session: SessionContext, ...args: Args) => Promise<Response>
): (...args: Args) => Promise<Response> {
  return soloConAvisosEquipo(withConfigAuth(handler));
}
