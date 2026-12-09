import { z } from "zod";

const idProfesional = /^[1-9]\d*$/;
const perfilSchema = z.object({
  user_id: z.string().regex(idProfesional),
  username: z.string().trim().min(1).nullish().catch(null),
});

type Verificacion =
  | { ok: true; username: string | null }
  | { ok: false; status: number; code: string; message: string };

function leerPerfil(texto: string) {
  let respuesta: unknown = JSON.parse(texto, (clave, valor: unknown, contexto?: { source?: string }) => {
    // Un ID puede superar la precisión de Number. Solo se acepta el literal original.
    return clave === "user_id" && typeof valor === "number" ? contexto?.source ?? null : valor;
  });
  // La guía de Instagram Login también muestra un perfil dentro de data.
  if (respuesta && typeof respuesta === "object" && "data" in respuesta) {
    if ("user_id" in respuesta || !Array.isArray(respuesta.data) || respuesta.data.length !== 1) return null;
    respuesta = respuesta.data[0];
  }
  const perfil = perfilSchema.safeParse(respuesta);
  return perfil.success ? perfil.data : null;
}

/** Vincula el token al ID de cuenta profesional que reciben los webhooks. */
export async function verificarCuentaMeta({ token, igUserId }: { token: string; igUserId: string }): Promise<Verificacion> {
  if (!idProfesional.test(igUserId)) {
    return { ok: false, status: 422, code: "invalid_body", message: "Usa el ID numérico de la cuenta profesional de Instagram" };
  }

  const url = `${process.env.IG_GRAPH_BASE_URL ?? "https://graph.instagram.com"}/${
    process.env.META_GRAPH_API_VERSION ?? "v25.0"
  }/me?fields=user_id,username`;

  let respuesta: Response;
  try {
    respuesta = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(10_000),
      redirect: "error",
    });
  } catch {
    return { ok: false, status: 503, code: "platform_unavailable", message: "No se pudo contactar la plataforma; intenta de nuevo" };
  }

  if (!respuesta.ok) {
    return { ok: false, status: 422, code: "invalid_token", message: "El token de Instagram no es válido o no tiene permiso de mensajes" };
  }

  const perfil = await respuesta.text().then(leerPerfil).catch(() => null);
  if (!perfil) {
    return { ok: false, status: 502, code: "platform_response_invalid", message: "Instagram no devolvió el user_id de una sola cuenta profesional" };
  }
  if (perfil.user_id !== igUserId) {
    return { ok: false, status: 422, code: "id_mismatch", message: "El ID de la cuenta debe coincidir con el campo user_id del token de Instagram" };
  }
  return { ok: true, username: perfil.username ?? null };
}
