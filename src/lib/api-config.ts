// Permiso de configuración en el borde de la API (#244).
//
// `withAuth` solo comprueba que haya sesión. Las rutas de Ajustes que cambian
// la conexión de WhatsApp, la llave de IA, los canales o las integraciones
// necesitan además que quien llama pueda CONFIGURAR (owner o admin): un
// `member` atiende la Bandeja y no debe poder desconectar el número ni
// redirigir el proveedor de IA a otro servidor.
import type { SessionContext } from "@/lib/auth/session";
import { canConfigure } from "@/lib/auth/roles";
import { apiError, withAuth } from "@/lib/api";

export const FORBIDDEN_CONFIG_MESSAGE =
  "Solo el propietario o un administrador puede cambiar la configuración";

/**
 * Como `withAuth`, pero responde 403 si el rol de la sesión no puede
 * configurar. El handler solo corre para owner y admin.
 */
export function withConfigAuth<Args extends unknown[]>(
  handler: (session: SessionContext, ...args: Args) => Promise<Response>
): (...args: Args) => Promise<Response> {
  return withAuth(async (session: SessionContext, ...args: Args) => {
    if (!canConfigure(session.role)) {
      return apiError(403, "forbidden", FORBIDDEN_CONFIG_MESSAGE);
    }
    return handler(session, ...args);
  });
}
