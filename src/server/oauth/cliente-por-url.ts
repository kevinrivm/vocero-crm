import { createHash } from "node:crypto";
import { lookup } from "node:dns/promises";
import https from "node:https";
import { z } from "zod";
import { isMockEnabled } from "@/lib/env";
import { direccionPublica } from "./red";
import { redirectRegistrable } from "./nucleo";

/**
 * Clientes cuyo `client_id` es una URL (Client ID Metadata Documents, la forma
 * de registrarse que pide la especificación de autorización del MCP desde
 * 2025-11-25). Muse de Meta se presenta así: su `client_id` es
 * `https://platform.muse.ai/oauth/client-metadata.json` y nunca llama al
 * registro dinámico.
 *
 * El documento lo publica la app en SU dominio, así que nadie más puede
 * cambiarle las direcciones de regreso: se descarga, se comprueba que dice ser
 * esa misma URL y se guarda como un cliente más del negocio, con un id local
 * derivado (un cliente por negocio y URL). Así las autorizaciones, los tokens y
 * Ajustes → API funcionan igual que con un cliente registrado.
 *
 * El CRM descarga esa URL DESDE DENTRO de la red de la instancia: solo https, solo
 * direcciones públicas, conectando a la misma dirección que se comprobó, sin
 * redirecciones, con tope de tiempo y de tamaño.
 */

/** La especificación sugiere 5 KB; se deja margen para clientes con muchas URIs. */
export const MAX_BYTES_DOCUMENTO = 16 * 1024;
const ESPERA_MS = 5_000;
const VIDA_CACHE_MS = 5 * 60_000;
const VIDA_CACHE_FALLO_MS = 30_000;
export const MAX_LARGO_CLIENT_ID_URL = 500;

/** Prefijo del id local; no choca con `vc_` + nanoid de los registrados. */
export const PREFIJO_CLIENTE_URL = "vcu_";

/**
 * ¿Este `client_id` es una URL de documento de metadatos? https, con ruta,
 * sin credenciales ni fragmento. En local (mocks encendidos) se admite
 * además http de loopback para que el E2E sirva su propio documento.
 */
export function esClienteUrl(clientId: string | null | undefined): clientId is string {
  if (!clientId || clientId.length > MAX_LARGO_CLIENT_ID_URL) return false;
  let u: URL;
  try {
    u = new URL(clientId);
  } catch {
    return false;
  }
  if (u.username || u.password || u.hash) return false;
  if (u.pathname === "/" || u.pathname === "") return false;
  if (u.protocol === "https:") return true;
  return esLoopbackDePruebas(u);
}

function esLoopbackDePruebas(u: URL): boolean {
  return isMockEnabled() && u.protocol === "http:" && u.hostname === "127.0.0.1";
}

/** El id local de un cliente por URL en un negocio: estable, sin consultar nada. */
export function idLocalDeClienteUrl(organizationId: string, url: string): string {
  const huella = createHash("sha256").update(`${organizationId}\n${url}`).digest("base64url").slice(0, 32);
  return `${PREFIJO_CLIENTE_URL}${huella}`;
}

const esquemaDocumento = z.object({
  client_id: z.string(),
  client_name: z.string().max(200).optional(),
  redirect_uris: z.array(z.string().max(500)).min(1).max(10),
  token_endpoint_auth_method: z.string().optional(),
  grant_types: z.array(z.string()).optional(),
  response_types: z.array(z.string()).optional(),
});

export type DocumentoCliente = { clientId: string; nombre: string; redirectUris: string[] };

export class DocumentoClienteInvalido extends Error {}

/**
 * Pura: comprueba un documento ya descargado contra la URL que lo sirvió.
 * Solo clientes públicos (este servidor no emite secretos).
 */
export function validarDocumento(url: string, crudo: unknown): DocumentoCliente {
  const p = esquemaDocumento.safeParse(crudo);
  if (!p.success) throw new DocumentoClienteInvalido("El documento de la app no tiene el formato de OAuth");
  const d = p.data;
  if (d.client_id !== url) throw new DocumentoClienteInvalido("El documento de la app dice ser de otra dirección");
  if (d.token_endpoint_auth_method && d.token_endpoint_auth_method !== "none") {
    throw new DocumentoClienteInvalido("La app pide un secreto de cliente; aquí solo se admiten apps públicas con PKCE");
  }
  if (d.grant_types && !d.grant_types.includes("authorization_code")) {
    throw new DocumentoClienteInvalido("La app no usa el flujo de código de autorización");
  }
  if (d.response_types && !d.response_types.includes("code")) {
    throw new DocumentoClienteInvalido("La app no usa response_type=code");
  }
  if (d.redirect_uris.some((r) => !redirectRegistrable(r))) {
    throw new DocumentoClienteInvalido("Alguna dirección de regreso de la app no es válida");
  }
  const nombre = (d.client_name?.trim() || new URL(url).host).replace(/[\u0000-\u001f]/g, "").slice(0, 80);
  return { clientId: url, nombre, redirectUris: [...new Set(d.redirect_uris)] };
}

type EntradaCache = { expira: number } & ({ doc: DocumentoCliente } | { error: string });
const cache = new Map<string, EntradaCache>();

/** ¿Hay una respuesta vigente (buena o mala) para esta URL? Entonces no se descarga nada. */
export function enCache(url: string): boolean {
  return (cache.get(url)?.expira ?? 0) > Date.now();
}

/** Solo para pruebas. */
export function vaciarCacheClientesUrl() {
  cache.clear();
}

/**
 * Descarga y valida el documento (con caché corta: la pantalla de autorizar y
 * su POST lo piden seguido). Un fallo también se recuerda unos segundos para
 * que nadie use la pantalla como martillo contra un tercero.
 */
export async function documentoDeCliente(url: string): Promise<DocumentoCliente> {
  const ahora = Date.now();
  const previo = cache.get(url);
  if (previo && previo.expira > ahora) {
    if ("doc" in previo) return previo.doc;
    throw new DocumentoClienteInvalido(previo.error);
  }
  try {
    const crudo = await descargarJson(url);
    const doc = validarDocumento(url, crudo);
    cache.set(url, { doc, expira: ahora + VIDA_CACHE_MS });
    return doc;
  } catch (err) {
    const error = err instanceof DocumentoClienteInvalido ? err.message : "No se pudo leer el documento de la app";
    if (!(err instanceof DocumentoClienteInvalido)) console.warn(`[oauth] documento de cliente ${url}:`, err);
    cache.set(url, { error, expira: ahora + VIDA_CACHE_FALLO_MS });
    if (cache.size > 500) for (const [k, v] of cache) if (v.expira <= ahora) cache.delete(k);
    throw new DocumentoClienteInvalido(error);
  }
}

async function descargarJson(url: string): Promise<unknown> {
  const u = new URL(url);
  if (esLoopbackDePruebas(u)) {
    const res = await fetch(u, { redirect: "error", signal: AbortSignal.timeout(ESPERA_MS), headers: { accept: "application/json" } });
    if (!res.ok) throw new DocumentoClienteInvalido(`El documento de la app respondió ${res.status}`);
    const texto = await res.text();
    if (Buffer.byteLength(texto) > MAX_BYTES_DOCUMENTO) throw new DocumentoClienteInvalido("El documento de la app es demasiado grande");
    return JSON.parse(texto);
  }
  if (u.port && u.port !== "443") throw new DocumentoClienteInvalido("El documento de la app tiene que estar en el puerto normal de https");
  const host = u.hostname.replace(/^\[|\]$/g, "");
  const direcciones = await lookup(host, { all: true, verbatim: true });
  const elegida = direcciones[0];
  if (!elegida || direcciones.some((d) => !direccionPublica(d.address))) {
    throw new DocumentoClienteInvalido("El documento de la app no está en una dirección pública");
  }
  const texto = await new Promise<string>((resolve, reject) => {
    const req = https.get(
      u,
      {
        // Se conecta a la dirección que se comprobó, no a lo que el DNS diga ahora.
        lookup: (_h, opciones, cb) => {
          if ((opciones as { all?: boolean }).all) {
            (cb as unknown as (e: null, a: { address: string; family: number }[]) => void)(null, [elegida]);
          } else {
            cb(null, elegida.address, elegida.family);
          }
        },
        headers: { "user-agent": "Vocero/1.0 (OAuth)", accept: "application/json" },
        timeout: ESPERA_MS,
        agent: false,
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status !== 200) {
          res.resume();
          reject(new DocumentoClienteInvalido(`El documento de la app respondió ${status}`));
          return;
        }
        const partes: Buffer[] = [];
        let total = 0;
        res.on("data", (c: Buffer) => {
          total += c.length;
          if (total > MAX_BYTES_DOCUMENTO) {
            res.destroy();
            reject(new DocumentoClienteInvalido("El documento de la app es demasiado grande"));
            return;
          }
          partes.push(c);
        });
        res.on("end", () => resolve(Buffer.concat(partes).toString("utf8")));
        res.on("error", reject);
      }
    );
    req.on("timeout", () => req.destroy(new Error("tiempo de espera agotado")));
    req.on("error", reject);
  });
  try {
    return JSON.parse(texto);
  } catch {
    throw new DocumentoClienteInvalido("El documento de la app no es JSON");
  }
}
