import { randomInt } from "node:crypto";
import { graphRequest, MetaApiError } from "@/lib/meta/client";
import { saveCredentials } from "@/server/whatsapp/credentials";
import {
  descubrirCuentaDeMensajes,
  registerWebhookForNumber,
  type WebhookRegistration,
} from "@/server/whatsapp/connect";
import { webhookUrl, webhookVerifyToken } from "@/server/whatsapp/webhook-url";
import type { AppEmbebida } from "@/server/whatsapp/meta-app";
import { oauthGet, urlOauth } from "@/server/whatsapp/meta-oauth";

/**
 * 066 — «Conectar con Meta» (Embedded Signup v4), del lado del servidor.
 *
 * Puerto de la spec 104 del fork de un cliente:
 *
 *   canje del `code` → número de la WABA → registro con PIN →
 *   credenciales cifradas → webhook (cuenta de WhatsApp, de mensajes y número)
 *
 * 082 — Coexistencia (el número vive en la app WhatsApp Business): la cuenta
 * y el número pueden no venir en el evento y se deducen; el número JAMÁS se
 * registra (ya lo está, en la app) y la conexión se guarda con la bandera.
 *
 * Regla de esta frontera: ni el `code`, ni el token, ni el secreto, ni el
 * error crudo de Meta salen de aquí. Todo fallo es un `EmbeddedSignupError`
 * con un mensaje para quien conecta. Nada se guarda si algo falla antes de
 * las credenciales: la conexión anterior sigue como estaba.
 */

export class EmbeddedSignupError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status = 422
  ) {
    super(message);
    this.name = "EmbeddedSignupError";
  }
}

/**
 * Canje del código por el token del negocio, con la app que resolvió la
 * organización (081: la guardada en Ajustes o, sin ella, la del entorno).
 * Sin `redirect_uri`: el flujo del SDK de JS no lo usa. Nunca se propaga la
 * URL ni la respuesta (ver `meta-oauth.ts`).
 */
export async function canjearCodigo(code: string, app: AppEmbebida): Promise<string> {
  const r = await oauthGet(
    urlOauth({ client_id: app.appId, client_secret: app.secret, code })
  );
  if (r.accessToken) return r.accessToken;
  throw new EmbeddedSignupError(
    "exchange_failed",
    app.source === "org"
      ? "Meta no pudo completar la autorización. Revisa en Ajustes → WhatsApp que el App ID, la clave secreta y el Configuration ID sean de la misma app y vuelve a conectar."
      : "Meta no pudo completar la autorización. Revisa que META_APP_ID, META_APP_SECRET y la configuración de Embedded Signup sean de la misma app y vuelve a conectar."
  );
}

export type NumeroDeLaWaba = {
  id: string;
  /** 082 — Solo cuando se pregunta por el número uno a uno. */
  is_on_biz_app?: boolean;
  display_phone_number?: string;
  verified_name?: string;
  status?: string;
  platform_type?: string;
};

async function graph<T>(
  path: string,
  token: string,
  opts: { method?: "GET" | "POST"; body?: unknown } = {}
): Promise<T> {
  try {
    return await graphRequest<T>(path, { token, method: opts.method, body: opts.body });
  } catch (err) {
    if (err instanceof MetaApiError && (err.status === 0 || err.status >= 500)) {
      throw new EmbeddedSignupError(
        "meta_unavailable",
        "No pudimos contactar con Meta. Inténtalo de nuevo; tu conexión anterior se conserva.",
        503
      );
    }
    throw new EmbeddedSignupError(
      "meta_rejected",
      "Meta no aceptó este paso. Revisa que hayas compartido la cuenta de WhatsApp y el número en la ventana de Meta, y vuelve a conectar."
    );
  }
}

/**
 * El número que se conecta. Con `phoneNumberId` (el del evento) se comprueba
 * que sea de la WABA autorizada. Sin él, se usa el único número de la WABA;
 * con varios no se adivina (CA-3).
 */
export async function resolverNumero(
  token: string,
  wabaId: string,
  phoneNumberId: string | null,
  opts: { coexistence?: boolean } = {}
): Promise<NumeroDeLaWaba> {
  const numeros: NumeroDeLaWaba[] = [];
  let after: string | undefined;
  // No se sigue `paging.next`: una URL de fuera nunca recibe el token.
  for (let pagina = 0; pagina < 10; pagina++) {
    const res = await graph<{
      data?: NumeroDeLaWaba[];
      paging?: { cursors?: { after?: string }; next?: string };
    }>(
      `${wabaId}/phone_numbers?fields=id,display_phone_number,verified_name,status,platform_type&limit=100${
        after ? `&after=${encodeURIComponent(after)}` : ""
      }`,
      token
    );
    numeros.push(...(res.data ?? []));
    if (!res.paging?.next || !res.paging.cursors?.after) break;
    after = res.paging.cursors.after;
  }
  let elegido = phoneNumberId
    ? numeros.find((n) => n.id === phoneNumberId)
    : numeros.length === 1
      ? numeros[0]
      : undefined;
  // 082 — En coexistencia Meta suele cerrar sin el número: de varios, el
  // único que Meta reporta en la app. Con dos o ninguno no se adivina:
  // conectar el número equivocado dejaría escuchando el de otro.
  if (!elegido && !phoneNumberId && opts.coexistence && numeros.length > 1) {
    const enLaApp = await numerosEnLaApp(token, numeros);
    if (enLaApp.length === 1) elegido = enLaApp[0];
    else {
      throw new EmbeddedSignupError(
        "numero_no_identificado",
        "Meta no dijo cuál de los números de tu cuenta es el de la app WhatsApp Business. No se guardó nada; repite la conexión."
      );
    }
  }
  if (!elegido) {
    throw new EmbeddedSignupError(
      phoneNumberId ? "asset_mismatch" : numeros.length > 1 ? "varios_numeros" : "sin_numero",
      phoneNumberId
        ? "El número elegido no pertenece a la cuenta de WhatsApp que se autorizó."
        : numeros.length > 1
          ? "La cuenta de WhatsApp tiene varios números y Meta no dijo cuál se conectó. Repite la conexión eligiendo el número, o conéctalo a mano."
          : "Meta no devolvió ningún número en esa cuenta de WhatsApp. Repite la conexión y agrega el número en la ventana de Meta."
    );
  }
  if (!elegido.display_phone_number) {
    throw new EmbeddedSignupError("asset_mismatch", "Meta no devolvió los datos del número.");
  }
  if (elegido.platform_type === "ON_PREMISE") {
    throw new EmbeddedSignupError(
      "migration_required",
      "Ese número usa la API local antigua y requiere una migración. No se modificó nada."
    );
  }
  return elegido;
}

/** Cuántos números se le preguntan uno a uno a Meta antes de rendirse. */
const CANDIDATOS_EN_LA_APP = 20;

/** 082 — Los números que Meta reporta en la app WhatsApp Business. */
async function numerosEnLaApp(
  token: string,
  numeros: NumeroDeLaWaba[]
): Promise<NumeroDeLaWaba[]> {
  if (numeros.length > CANDIDATOS_EN_LA_APP) return [];
  const enLaApp: NumeroDeLaWaba[] = [];
  for (const n of numeros) {
    const nodo = await graph<{ is_on_biz_app?: boolean }>(
      `${n.id}?fields=is_on_biz_app`,
      token
    ).catch(() => null);
    if (nodo?.is_on_biz_app === true) enLaApp.push(n);
  }
  return enLaApp;
}

/**
 * 082 — La cuenta de WhatsApp que la persona autorizó, leída de la
 * autorización misma (`debug_token`), para cuando la ventana cerró sin
 * decirla. Solo vale si la autorización es de ESTA app y nombra exactamente
 * una cuenta: con dos no se adivina cuál quería conectar.
 */
export async function cuentaDeLaAutorizacion(token: string, app: AppEmbebida): Promise<string> {
  const r = await graph<{
    data?: {
      app_id?: string;
      is_valid?: boolean;
      granular_scopes?: { scope?: string; target_ids?: string[] }[];
    };
  }>(`debug_token?input_token=${encodeURIComponent(token)}`, `${app.appId}|${app.secret}`);
  if (!r.data?.is_valid || r.data.app_id !== app.appId) {
    throw new EmbeddedSignupError(
      "exchange_failed",
      "Meta no devolvió una autorización válida de esta app. Repite la conexión; no se guardó nada."
    );
  }
  const ids = new Set<string>();
  for (const permiso of r.data.granular_scopes ?? []) {
    if (permiso.scope !== "whatsapp_business_management") continue;
    for (const id of permiso.target_ids ?? []) if (/^\d{1,32}$/.test(id)) ids.add(id);
  }
  if (ids.size !== 1) {
    throw new EmbeddedSignupError(
      "cuenta_no_identificada",
      "Meta no dijo qué cuenta de WhatsApp conectaste. No se guardó nada; repite la conexión eligiendo una sola cuenta."
    );
  }
  return [...ids][0]!;
}

/** Seis dígitos para la verificación en dos pasos del número. */
export function generarPin(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, "0");
}

/**
 * Registra el número en la Cloud API con su PIN (CA-4). Si ya está
 * `CONNECTED`, no se toca: re-registrar con otro PIN fallaría.
 */
export async function registrarNumero(
  token: string,
  numero: NumeroDeLaWaba,
  pin: string
): Promise<boolean> {
  if (numero.status === "CONNECTED") return false;
  let res: { success?: boolean };
  try {
    res = await graph<{ success?: boolean }>(`${numero.id}/register`, token, {
      method: "POST",
      body: { messaging_product: "whatsapp", pin },
    });
  } catch (err) {
    if (err instanceof EmbeddedSignupError && err.code === "meta_rejected") {
      throw new EmbeddedSignupError(
        "registration_failed",
        "Meta no registró el número. Si ya tenía verificación en dos pasos, escribe su PIN y repite la conexión. No se guardó nada."
      );
    }
    throw err;
  }
  if (!res.success) {
    throw new EmbeddedSignupError(
      "registration_failed",
      "Meta no confirmó el registro del número. Repite la conexión; no se guardó nada."
    );
  }
  return true;
}

export type ResultadoAlta = {
  displayPhoneNumber: string;
  wabaId: string;
  phoneNumberId: string;
  messagingAccountId: string | null;
  /** true si esta alta llamó a `/register` (el número no estaba conectado). */
  registered: boolean;
  /** 082 — El número sigue en la app WhatsApp Business del teléfono. */
  coexistence: boolean;
  /**
   * El PIN que generó el servidor, para que el dueño lo guarde. Solo viaja
   * en esta respuesta: no se guarda ni se registra en logs.
   */
  generatedPin?: string;
  webhook: WebhookRegistration;
};

export async function completarAltaEmbebida(input: {
  organizationId: string;
  /** La app de la organización (081), ya resuelta por la ruta. */
  app: AppEmbebida;
  code: string;
  /** 082 — Puede faltar en coexistencia: se lee de la autorización. */
  wabaId: string | null;
  phoneNumberId: string | null;
  /** El PIN que ya tenía el número; sin él, se genera uno. */
  pin: string | null;
  /** 082 — Meta cerró con la variante de la app WhatsApp Business. */
  coexistence?: boolean;
}): Promise<ResultadoAlta> {
  const coexistence = input.coexistence === true;
  const token = await canjearCodigo(input.code, input.app);
  const wabaId = input.wabaId ?? (await cuentaDeLaAutorizacion(token, input.app));
  const numero = await resolverNumero(token, wabaId, input.phoneNumberId, { coexistence });
  // 082 — En coexistencia el número ya está registrado en la app: registrarlo
  // por Cloud API lo sacaría del teléfono. Ni PIN ni `/register`.
  const pin = coexistence ? null : (input.pin ?? generarPin());
  const registered = pin ? await registrarNumero(token, numero, pin) : false;

  // 065 — Best-effort: sin ella, el dueño la escribe en el formulario manual.
  const messagingAccountId = await descubrirCuentaDeMensajes(wabaId, token);

  await saveCredentials({
    organizationId: input.organizationId,
    wabaId,
    messagingAccountId,
    phoneNumberId: numero.id,
    token,
    displayPhoneNumber: numero.display_phone_number ?? null,
    verifiedName: numero.verified_name ?? null,
    // Siempre explícita: reconectar el mismo número por el otro camino la cambia.
    coexistence,
  });

  const webhook = await registerWebhookForNumber({
    wabaId,
    phoneNumberId: numero.id,
    token,
    webhookUrl: webhookUrl("wa"),
    verifyToken: webhookVerifyToken(),
    messagingAccountId,
    // 083 — Quien completa la ventana de Meta acaba de autorizar ESTA
    // instancia para esa cuenta: un override ajeno que siga en la WABA (otra
    // instancia que la conectó antes, Nea 1.x, una agencia) se quita, como
    // «Recuperar el webhook». Respetarlo dejaba el número «conectado» sin
    // recibir nada. El guardado manual sigue respetándolo.
    forzar: true,
    appId: input.app.appId,
  });

  return {
    displayPhoneNumber: numero.display_phone_number!,
    wabaId,
    phoneNumberId: numero.id,
    messagingAccountId,
    registered,
    coexistence,
    ...(registered && pin && !input.pin ? { generatedPin: pin } : {}),
    webhook,
  };
}
