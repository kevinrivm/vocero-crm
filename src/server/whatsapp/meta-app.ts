import { getDb, schema } from "@/lib/db";
import { newId } from "@/lib/db/ids";
import { scoped } from "@/lib/db/tenant";
import { decryptSecret, encryptSecret } from "@/lib/crypto";
import { getEnv } from "@/lib/env";
import { graphRequest } from "@/lib/meta/client";
import { oauthGet, urlOauth } from "@/server/whatsapp/meta-oauth";

/**
 * 081 — La app de Meta con la que la organización hace «Conectar con Meta».
 *
 * Precedencia: la fila de `meta_app_settings` manda; sin fila, las tres
 * variables del entorno (`META_APP_ID`, `META_EMBEDDED_CONFIG_ID`,
 * `META_APP_SECRET`) son el respaldo. El secreto de la fila SOLO canjea el
 * `code` del Embedded Signup: la firma de los webhooks sigue con el del
 * entorno.
 *
 * Regla de esta frontera: el secreto en claro solo sale de aquí hacia el
 * canje y la verificación; hacia fuera, sus últimos 4.
 */

const numerico = /^\d{1,32}$/;

export type OrigenApp = "org" | "env";

/** Lo que usa el alta. Incluye el secreto: nunca hacia el cliente. */
export type AppEmbebida = {
  source: OrigenApp;
  appId: string;
  configId: string;
  secret: string;
  graphVersion: string;
};

/** Lo que puede salir hacia el cliente. */
export type AppPublica = {
  source: OrigenApp;
  appId: string;
  configId: string;
  appName: string | null;
  /** Solo de la fila: del entorno no se enseña nada del secreto. */
  secretLast4: string | null;
  verifiedAt: Date | null;
  updatedAt: Date | null;
};

type Row = typeof schema.metaAppSettings.$inferSelect;

async function rowDe(organizationId: string): Promise<Row | null> {
  const rows = await getDb()
    .select()
    .from(schema.metaAppSettings)
    .where(scoped(schema.metaAppSettings.organizationId, organizationId))
    .limit(1);
  return rows[0] ?? null;
}

/** El respaldo del entorno, si está completo y bien formado. */
export function appDelEntorno(): Omit<AppEmbebida, "source"> | null {
  const env = getEnv();
  const appId = env.META_APP_ID?.trim() ?? "";
  const configId = env.META_EMBEDDED_CONFIG_ID?.trim() ?? "";
  const secret = env.META_APP_SECRET?.trim() ?? "";
  if (!numerico.test(appId) || !numerico.test(configId) || !secret) return null;
  return { appId, configId, secret, graphVersion: env.META_GRAPH_API_VERSION };
}

/** La app que usa ESTA organización: la fila, o el entorno, o ninguna. */
export async function resolverAppEmbebida(organizationId: string): Promise<{
  app: AppEmbebida | null;
  publica: AppPublica | null;
}> {
  const row = await rowDe(organizationId);
  if (row) {
    return {
      app: {
        source: "org",
        appId: row.appId,
        configId: row.configId,
        secret: decryptSecret({ cipher: row.secretCipher, iv: row.secretIv, tag: row.secretTag }),
        graphVersion: getEnv().META_GRAPH_API_VERSION,
      },
      publica: publicaDe(row),
    };
  }
  const env = appDelEntorno();
  if (!env) return { app: null, publica: null };
  return {
    app: { source: "env", ...env },
    publica: {
      source: "env",
      appId: env.appId,
      configId: env.configId,
      appName: null,
      secretLast4: null,
      verifiedAt: null,
      updatedAt: null,
    },
  };
}

function publicaDe(row: Row): AppPublica {
  return {
    source: "org",
    appId: row.appId,
    configId: row.configId,
    appName: row.appName,
    secretLast4: row.secretLast4,
    verifiedAt: row.verifiedAt,
    updatedAt: row.updatedAt,
  };
}

export type Verificacion =
  | { estado: "ok"; appName: string | null }
  | { estado: "rechazada" }
  | { estado: "sin_respuesta" };

/**
 * ¿Meta reconoce este App ID con este secreto? Se pide un token de app
 * (`grant_type=client_credentials`): un 4xx es un no; sin respuesta o 5xx,
 * no se sabe. Con el token se lee el nombre de la app, best-effort.
 */
export async function verificarApp(appId: string, secret: string): Promise<Verificacion> {
  const r = await oauthGet(
    urlOauth({ client_id: appId, client_secret: secret, grant_type: "client_credentials" })
  );
  if (r.status === 0 || r.status >= 500) return { estado: "sin_respuesta" };
  if (r.status !== 200 || !r.accessToken) return { estado: "rechazada" };
  let appName: string | null = null;
  try {
    const app = await graphRequest<{ id?: string; name?: string }>(`${appId}?fields=id,name`, {
      token: r.accessToken,
    });
    if (typeof app.name === "string" && app.name.trim()) appName = app.name.trim().slice(0, 200);
  } catch {
    // El nombre es adorno: sin él la app igual quedó verificada.
  }
  return { estado: "ok", appName };
}

export class MetaAppError extends Error {
  constructor(
    readonly code: "meta_rechazo" | "falta_secreto",
    message: string
  ) {
    super(message);
    this.name = "MetaAppError";
  }
}

/**
 * Guarda (o reemplaza) la app de la organización. El secreto puede omitirse
 * solo si ya hay fila con el MISMO App ID (cambiar el Configuration ID): un
 * secreto es de una app.
 */
export async function guardarAppEmbebida(input: {
  organizationId: string;
  appId: string;
  configId: string;
  secret: string | null;
}): Promise<{ app: AppPublica; verified: boolean }> {
  const actual = await rowDe(input.organizationId);
  let secret = input.secret?.trim() || null;
  if (!secret) {
    if (!actual || actual.appId !== input.appId) {
      throw new MetaAppError(
        "falta_secreto",
        "Escribe la clave secreta de la app: es necesaria cuando la app es nueva o cambia el App ID."
      );
    }
    secret = decryptSecret({
      cipher: actual.secretCipher,
      iv: actual.secretIv,
      tag: actual.secretTag,
    });
  }

  const v = await verificarApp(input.appId, secret);
  if (v.estado === "rechazada") {
    throw new MetaAppError(
      "meta_rechazo",
      "Meta no reconoce ese App ID con esa clave secreta. Cópialos de Configuración › Básica de la misma app y vuelve a guardar."
    );
  }

  const now = new Date();
  const enc = encryptSecret(secret);
  const valores = {
    appId: input.appId,
    configId: input.configId,
    secretCipher: enc.cipher,
    secretIv: enc.iv,
    secretTag: enc.tag,
    secretLast4: secret.slice(-4),
    appName:
      v.estado === "ok" ? v.appName : actual?.appId === input.appId ? actual.appName : null,
    verifiedAt: v.estado === "ok" ? now : null,
    updatedAt: now,
  };
  const db = getDb();
  const [row] = await db
    .insert(schema.metaAppSettings)
    .values({ id: newId("metaApp"), organizationId: input.organizationId, ...valores, createdAt: now })
    .onConflictDoUpdate({ target: schema.metaAppSettings.organizationId, set: valores })
    .returning();
  return { app: publicaDe(row!), verified: v.estado === "ok" };
}

/** Quita la app guardada: vuelve el respaldo del entorno, si lo hay. */
export async function quitarAppEmbebida(organizationId: string): Promise<void> {
  await getDb()
    .delete(schema.metaAppSettings)
    .where(scoped(schema.metaAppSettings.organizationId, organizationId));
}
