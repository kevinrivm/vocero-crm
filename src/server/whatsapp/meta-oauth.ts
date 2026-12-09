import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { getEnv } from "@/lib/env";

/**
 * GET a `oauth/access_token` de Graph (066, 081). Meta exige el secreto en
 * la query, así que se usa `node:https` y no `fetch`: la URL no termina en
 * las trazas de Next. Nunca se propaga la URL ni el cuerpo de la respuesta.
 *
 * `status` 0 = no hubo respuesta (red, timeout, transporte no permitido).
 */
export type RespuestaOauth = { status: number; accessToken: string | null };

export function urlOauth(params: Record<string, string>): URL {
  const env = getEnv();
  const url = new URL(
    `${env.META_GRAPH_BASE_URL}/${env.META_GRAPH_API_VERSION}/oauth/access_token`
  );
  url.search = new URLSearchParams(params).toString();
  return url;
}

export function oauthGet(url: URL): Promise<RespuestaOauth> {
  // http solo hacia el wa-mock local, nunca en producción.
  const local =
    url.protocol === "http:" &&
    process.env.NODE_ENV !== "production" &&
    ["localhost", "127.0.0.1"].includes(url.hostname);
  if (url.protocol !== "https:" && !local) {
    return Promise.resolve({ status: 0, accessToken: null });
  }
  const send = url.protocol === "https:" ? httpsRequest : httpRequest;
  return new Promise((resolve) => {
    let listo = false;
    const fin = (r: RespuestaOauth) => {
      if (listo) return;
      listo = true;
      resolve(r);
    };
    const req = send(
      url,
      { method: "GET", timeout: 15_000, headers: { Accept: "application/json" } },
      (res) => {
        const status = res.statusCode ?? 0;
        let raw = "";
        res.setEncoding("utf8");
        res.on("data", (c: string) => {
          raw += c;
          if (raw.length > 131_072) req.destroy();
        });
        res.on("error", () => fin({ status: 0, accessToken: null }));
        res.on("end", () => {
          if (status !== 200) return fin({ status, accessToken: null });
          try {
            const v = JSON.parse(raw) as { access_token?: unknown };
            fin({
              status,
              accessToken:
                typeof v.access_token === "string" && v.access_token ? v.access_token : null,
            });
          } catch {
            fin({ status, accessToken: null });
          }
        });
      }
    );
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", () => fin({ status: 0, accessToken: null }));
    req.end();
  });
}
