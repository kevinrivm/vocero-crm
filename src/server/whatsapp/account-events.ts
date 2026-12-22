import type { WebhookValue } from "@/server/inbox/webhook";
import { conexionesDeWaba, markReconnectRequired } from "@/server/whatsapp/credentials";

/**
 * 082 — Avisos de `account_update` que significan «Meta ya no entrega ni
 * acepta nada por esta conexión» (puerto de la 218 de Cloud).
 *
 * `PARTNER_REMOVED`: el negocio quitó la app, o Meta lo hizo por él. Con un
 * número en coexistencia es el camino normal: se desconecta desde el teléfono
 * (Ajustes → Cuenta → Plataforma para empresas) o lo desconecta Meta sola por
 * inactividad de la app, cambio de número o reinstalación.
 * `ACCOUNT_OFFBOARDED`: el número en coexistencia se dio de baja de la
 * plataforma al cambiar de teléfono y volver a registrarse.
 *
 * Marcar «hay que reconectar» pausa los envíos con ese aviso en vez de que
 * fallen uno por uno. El evento entra por el mismo webhook que los mensajes
 * (token en la URL y, con `META_APP_SECRET`, firma), y en el raíz una
 * instancia es un negocio: no hace falta la puerta por organización de Cloud.
 */
const DESCONEXIONES = new Set(["PARTNER_REMOVED", "ACCOUNT_OFFBOARDED"]);

const digitos = (valor: string | null | undefined) => (valor ?? "").replace(/\D/g, "");

/**
 * ¿Son el mismo número? Meta manda el del evento sin formato y el guardado
 * viene con él; en México, además, uno puede traer el `1` tras la lada y el
 * otro no. Por eso se comparan también los diez últimos dígitos.
 */
export function mismoNumero(a: string | null | undefined, b: string | null | undefined): boolean {
  const x = digitos(a);
  const y = digitos(b);
  if (!x || !y) return false;
  if (x === y) return true;
  return x.length >= 10 && y.length >= 10 && x.slice(-10) === y.slice(-10);
}

/** Marca las conexiones a las que se refiere el aviso; devuelve sus organizaciones. */
export async function processAccountUpdateValue(
  wabaId: string | null,
  value: WebhookValue
): Promise<string[]> {
  if (!wabaId || !value.event || !DESCONEXIONES.has(value.event)) return [];
  const marcadas: string[] = [];
  for (const conexion of await conexionesDeWaba(wabaId)) {
    // Con número en el aviso, solo ese; sin él, la baja de la app solo toca
    // a quien vive en ella.
    if (value.phone_number) {
      if (!mismoNumero(value.phone_number, conexion.displayPhoneNumber)) continue;
    } else if (value.event === "ACCOUNT_OFFBOARDED" && !conexion.coexistence) {
      continue;
    }
    await markReconnectRequired(conexion.organizationId);
    marcadas.push(conexion.organizationId);
    // El motivo sí, el número no: los logs no llevan datos del negocio.
    console.info(
      `[whatsapp] ${conexion.organizationId}: Meta avisa ${value.event}` +
        (value.disconnection_info?.reason ? ` (${value.disconnection_info.reason})` : "") +
        " — conexión marcada para reconectar"
    );
  }
  return marcadas;
}
