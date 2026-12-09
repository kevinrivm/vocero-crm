import { getEnv } from "@/lib/env";

/**
 * 066/081 — El popup de Meta y la configuración de la app se usan desde
 * esta instancia y desde ningún otro sitio: el `Origin` tiene que ser el de
 * `APP_BASE_URL` o el host que atendió la petición (detrás del proxy,
 * `x-forwarded-host`).
 */
export function mismoOrigen(req: Request): boolean {
  try {
    const origin = new URL(req.headers.get("origin") ?? "");
    if (origin.origin === new URL(getEnv().APP_BASE_URL).origin) return true;
    const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
    return Boolean(host) && origin.host === host;
  } catch {
    return false;
  }
}

/** El dominio que el dueño pega en el panel de Meta (SDK de JS, dominios). */
export function dominioPublico(): string {
  try {
    return new URL(getEnv().APP_BASE_URL).host;
  } catch {
    return "";
  }
}
