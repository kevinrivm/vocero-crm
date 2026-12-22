"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useCargar } from "@/components/use-cargar";
import { systemText } from "@/lib/i18n";
import { useI18n } from "@/components/i18n-provider";
import Script from "next/script";
import { CheckCircle2, Info, KeyRound, ShieldCheck, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { leerEventoDeAlta, opcionesDeInit, opcionesDeLogin } from "@/lib/meta/signup-event";

/**
 * 066 — «Conectar con Meta» (Embedded Signup v4).
 *
 * 081 — La tarjeta está siempre para quien configura. Sin app de Meta (ni
 * guardada aquí ni en las variables del servidor) pide App ID,
 * Configuration ID y App Secret; con app, ofrece el botón y deja cambiarla
 * o quitarla. Un miembro sin rol solo la ve si ya hay app.
 *
 * 082 — La ventana de Meta se abre en la variante de coexistencia: ofrece
 * conectar el número que ya vive en la app WhatsApp Business o uno nuevo, y
 * el servidor decide por el evento de cierre (el de la app no se registra).
 *
 * El popup tiene que abrirse DIRECTO en el clic: un `await` antes y el
 * navegador lo bloquea. Por eso todo lo que necesita `FB.login` se carga al
 * montar, no al pulsar.
 */

type Config = {
  ready: boolean;
  canManage: boolean;
  /** `org` = guardada en Ajustes; `env` = variables del servidor. */
  source?: "org" | "env" | null;
  appId?: string | null;
  configId?: string | null;
  appName?: string | null;
  secretLast4?: string | null;
  verifiedAt?: string | null;
  graphVersion?: string;
  publicDomain?: string;
};
type Facebook = {
  init: (o: object) => void;
  login: (cb: (r: { authResponse?: { code?: string } | null }) => void, o: object) => void;
};
type Pendiente = {
  pin: string | null;
  code?: string;
  evento?: { wabaId: string | null; phoneNumberId: string | null; coexistence: boolean };
  enviando: boolean;
};
export type ResultadoEmbebido = {
  displayPhoneNumber: string;
  /** 082 — El número sigue en la app WhatsApp Business del teléfono. */
  coexistence?: boolean;
  generatedPin?: string;
  /** 083 — `recuperadoDe`: el host del override ajeno que se quitó de la cuenta. */
  webhook: unknown;
};

/** 083 — El host al que iban los mensajes antes de conectar, si se quitó. */
function recuperadoDe(webhook: unknown): string | null {
  if (!webhook || typeof webhook !== "object") return null;
  const host = (webhook as { recuperadoDe?: unknown }).recuperadoDe;
  return typeof host === "string" && host ? host : null;
}

/** 082 — Lo que cambia en la app WhatsApp Business al conectarla (de la 218 de Cloud). */
const CAMBIOS_EN_LA_APP = [
  "En la ventana de Meta elige conectar tu app de WhatsApp Business: Meta te manda un mensaje a esa app para que confirmes. Ten el teléfono a la mano y con internet.",
  "Lo que contestes desde el teléfono aparece en la bandeja, y el agente te deja esa conversación a ti.",
  "Quien te escribió antes de conectar tiene que volver a escribirte para que el CRM pueda contestarle.",
  "Tu historial anterior no se importa: el CRM empieza con los mensajes nuevos. Si Meta te pregunta si compartes tu historial, puedes decir que no.",
  "Las listas de difusión quedan solo de lectura, y los mensajes temporales y de «ver una vez» se apagan en tus chats.",
  "Se cierran WhatsApp Web y tus otros dispositivos vinculados; puedes volver a vincularlos después. Los grupos no aparecen en el CRM.",
  "Abre la app al menos cada dos semanas: si pasa más tiempo, Meta desconecta el número del CRM.",
  "Si Meta dice que tu número todavía no puede conectarse, es que lleva poco tiempo en WhatsApp Business: úsalo unos días y vuelve a intentarlo.",
] as const;

const fb = () => (window as Window & { FB?: Facebook }).FB;
const API = "/api/settings/whatsapp/embedded";
const API_APP = `${API}/app`;

export function EmbeddedSignup({
  onConnected,
}: {
  onConnected: (resultado: ResultadoEmbebido) => void;
}) {
  const { t: tr, locale } = useI18n();
  const [config, setConfig] = useState<Config | null>(null);
  const [oculto, setOculto] = useState(false);
  const [sdk, setSdk] = useState(false);
  const [pin, setPin] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [exito, setExito] = useState<ResultadoEmbebido | null>(null);
  const [editando, setEditando] = useState(false);
  const [avisoApp, setAvisoApp] = useState("");
  const activo = useRef<Pendiente | null>(null);
  const reloj = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hecho = useRef(onConnected);
  useLayoutEffect(() => {
    hecho.current = onConnected;
  }, [onConnected]);

  const cargar = useCallback(async () => {
    const res = await fetch(API, { cache: "no-store" }).catch(() => null);
    if (!res) return setError("No pudimos comprobar si la conexión con Meta está disponible.");
    if (res.status === 404) return setOculto(true);
    if (res.ok) setConfig((await res.json()) as Config);
  }, []);

  useCargar(cargar);
  useEffect(() => {
    return () => {
      activo.current = null;
      if (reloj.current) clearTimeout(reloj.current);
    };
  }, []);

  // 081 — Si la app cambia con el SDK ya cargado, se vuelve a iniciar con el
  // App ID nuevo (el `onReady` del script solo corre la primera vez).
  const appIniciada = useRef<string | null>(null);
  useEffect(() => {
    const f = fb();
    if (!f || !config?.ready || !config.appId || !config.graphVersion) return;
    if (appIniciada.current === config.appId) return;
    f.init(opcionesDeInit(config.appId, config.graphVersion));
    appIniciada.current = config.appId;
    setSdk(true);
  }, [config]);

  const fallar = useCallback((msg: string) => {
    activo.current = null;
    if (reloj.current) clearTimeout(reloj.current);
    setBusy(false);
    setError(msg);
  }, []);

  const enviar = useCallback(async () => {
    const p = activo.current;
    if (!p?.code || !p.evento || p.enviando) return;
    p.enviando = true;
    if (reloj.current) clearTimeout(reloj.current);
    try {
      const res = await fetch(API, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          code: p.code,
          wabaId: p.evento.wabaId,
          phoneNumberId: p.evento.phoneNumberId,
          // 082 — En coexistencia el número no se registra: no hay PIN.
          pin: p.evento.coexistence ? null : p.pin,
          coexistence: p.evento.coexistence,
        }),
        signal: AbortSignal.timeout(120_000),
      });
      const data = (await res.json().catch(() => null)) as
        | (ResultadoEmbebido & { error?: { message?: string } })
        | null;
      if (!res.ok || !data) {
        return fallar(systemText(tr.locale, data?.error?.message) || tr("No se pudo completar la conexión."));
      }
      activo.current = null;
      setBusy(false);
      setPin("");
      setExito(data);
      hecho.current(data);
    } catch (e) {
      fallar(
        e instanceof Error && e.name === "TimeoutError"
          ? tr("La confirmación tardó demasiado. Recarga la página para ver si quedó conectado antes de repetir.")
          : tr("Sin conexión con el servidor.")
      );
    }
  }, [fallar, tr]);

  useEffect(() => {
    const recibir = (ev: MessageEvent) => {
      if (!activo.current || activo.current.enviando) return;
      const e = leerEventoDeAlta(ev.origin, ev.data);
      if (!e) return;
      if (e.kind === "cancel") return fallar(tr("La conexión se canceló en Meta. Puedes volver a intentarlo."));
      if (e.kind === "error") {
        return fallar(tr("Meta reportó un error{v0}. Puedes volver a intentarlo.", {
          v0: e.message ? ": " + e.message : "",
        }));
      }
      activo.current.evento = {
        wabaId: e.wabaId,
        phoneNumberId: e.phoneNumberId,
        coexistence: e.kind === "coexistence",
      };
      void enviar();
    };
    window.addEventListener("message", recibir);
    return () => window.removeEventListener("message", recibir);
  }, [enviar, fallar, tr]);

  function iniciarSdk() {
    const f = fb();
    if (!f || !config?.appId || !config.graphVersion) return;
    f.init(opcionesDeInit(config.appId, config.graphVersion));
    appIniciada.current = config.appId;
    setSdk(true);
  }

  async function quitarApp() {
    if (!window.confirm(tr("¿Quitar la app de Meta guardada? El número conectado no se desconecta."))) return;
    setError("");
    setAvisoApp("");
    const res = await fetch(API_APP, { method: "DELETE" }).catch(() => null);
    if (!res?.ok) {
      const data = (await res?.json().catch(() => null)) as { error?: { message?: string } } | null;
      return setError(data?.error?.message ?? "No se pudo quitar la app.");
    }
    setAvisoApp(tr("Quitaste la app guardada."));
    await cargar();
  }

  const pinValido = pin === "" || /^\d{6}$/.test(pin);

  function lanzar() {
    const f = fb();
    if (!f || !config?.configId || !pinValido || activo.current) return;
    const p: Pendiente = { pin: pin || null, enviando: false };
    activo.current = p;
    setBusy(true);
    setError("");
    setExito(null);
    reloj.current = setTimeout(
      () => fallar(tr("Meta no terminó la conexión. Permite las ventanas emergentes y vuelve a intentarlo.")),
      10 * 60_000
    );
    try {
      f.login((r) => {
        if (activo.current !== p || p.enviando) return;
        if (!r.authResponse?.code) return fallar(tr("Meta no autorizó la conexión. Puedes volver a intentarlo."));
        p.code = r.authResponse.code;
        void enviar();
      }, opcionesDeLogin(config.configId));
    } catch {
      fallar(tr("No se pudo abrir Meta. Permite las ventanas emergentes y vuelve a intentarlo."));
    }
  }

  if (oculto) return null;
  // Un miembro sin rol, sin app: no hay nada que pueda hacer aquí.
  if (config && !config.canManage && !config.ready) return null;

  const mostrarFormulario = Boolean(config?.canManage && (!config.ready || editando));
  const listo = Boolean(config?.ready && config.canManage && !editando);

  return (
    <Card>
      {config?.ready && config.canManage && (
        <Script
          id="meta-sdk"
          src={`https://connect.facebook.net/${locale === "pt-BR" ? "pt_BR" : "es_LA"}/sdk.js`}
          strategy="afterInteractive"
          onReady={iniciarSdk}
          onError={() => setError(tr("No se pudo cargar Meta. Revisa el bloqueador del navegador y recarga."))}
        />
      )}
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <ShieldCheck className="h-5 w-5 text-primary" /> {tr("Conectar con Meta")}
        </CardTitle>
        <CardDescription>
          {tr("La conexión oficial: autorizas tu cuenta en la ventana de Meta y el CRM conecta el número y el webhook sin copiar tokens. Sirve para el número que ya usas en la app WhatsApp Business (lo conservas ahí) y para uno nuevo.")}
          {config?.canManage && !config.ready &&
            " " + tr("Para usarla, primero guarda aquí los datos de tu app de Meta.")}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        {!config && !error && <p className="text-muted-foreground">{tr("Comprobando disponibilidad…")}</p>}
        {config && !config.canManage && (
          <p className="text-muted-foreground">{tr("Solo quien administra la cuenta puede conectar WhatsApp.")}</p>
        )}

        {mostrarFormulario && config && (
          <FormularioApp
            config={config}
            puedeCancelar={Boolean(config.ready)}
            onCancelar={() => setEditando(false)}
            onGuardada={async (verificada) => {
              setEditando(false);
              setError("");
              setAvisoApp(
                verificada
                  ? tr("App de Meta guardada y verificada.")
                  : tr("App guardada sin verificar: Meta no respondió. Si el botón falla, revisa los datos.")
              );
              await cargar();
            }}
          />
        )}

        {listo && config && (
          <AppEnUso config={config} onCambiar={() => setEditando(true)} onQuitar={() => void quitarApp()} />
        )}
        {avisoApp && !mostrarFormulario && (
          <p role="status" className="text-xs text-muted-foreground">
            {avisoApp}
          </p>
        )}

        {listo && (
          <>
            <div className="max-w-sm space-y-1.5">
              <Label htmlFor="embedded-pin">
                {tr("PIN de verificación en dos pasos")}{" "}
                <span className="font-normal text-muted-foreground">({tr("opcional")})</span>
              </Label>
              <Input
                id="embedded-pin"
                type="password"
                inputMode="numeric"
                autoComplete="off"
                maxLength={6}
                value={pin}
                disabled={busy}
                onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))}
              />
              <p className="text-xs text-muted-foreground">
                {tr("Solo para un número nuevo que ya tenga uno. Si lo dejas vacío, generamos uno al registrar el número y te lo mostramos una vez. El número de la app WhatsApp Business no lo necesita.")}
              </p>
            </div>
            <details className="max-w-prose text-xs text-muted-foreground">
              <summary className="cursor-pointer">
                {tr("Si conectas el número de tu app WhatsApp Business")}
              </summary>
              <ul className="mt-2 list-disc space-y-1 pl-4">
                {CAMBIOS_EN_LA_APP.map((c) => (
                  <li key={c}>{tr(c)}</li>
                ))}
              </ul>
            </details>

            <Button disabled={!sdk || busy || !pinValido} onClick={lanzar}>
              {busy ? tr("Completando la conexión…") : tr("Conectar con Meta")}
            </Button>
          </>
        )}

        {error && (
          <p role="alert" className="rounded-lg border border-danger-soft bg-danger-tint p-3 text-danger-text">
            {systemText(tr.locale, error)}
          </p>
        )}
        {exito && (
          <div
            role="status"
            className="space-y-2 rounded-lg border border-success-soft bg-success-tint p-3 text-success-text"
          >
            <p className="flex items-start gap-2">
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" /> {tr("Conectado")} {exito.displayPhoneNumber}.
              {exito.coexistence && " " + tr("Sigue funcionando en la app WhatsApp Business de tu teléfono.")}
            </p>
            {recuperadoDe(exito.webhook) && (
              <p className="flex items-start gap-2">
                <Info className="mt-0.5 h-4 w-4 shrink-0" />
                <span>
                  {tr("Tu cuenta mandaba los mensajes a {v0}. Desde ahora llegan aquí; si ese servicio ya no lo usas, desconecta el número también ahí.", { v0: recuperadoDe(exito.webhook) })}
                </span>
              </p>
            )}
            {exito.generatedPin && (
              <p className="flex items-start gap-2">
                <KeyRound className="mt-0.5 h-4 w-4 shrink-0" />
                <span>
                  {tr("PIN de verificación en dos pasos del número:")}{" "}
                  <b className="font-mono tracking-widest">{exito.generatedPin}</b>. {tr("Guárdalo en tu gestor de contraseñas: no lo volveremos a mostrar.")}
                </span>
              </p>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

/** 081 — La app con la que se conecta: de dónde sale y qué se puede hacer. */
function AppEnUso({
  config,
  onCambiar,
  onQuitar,
}: {
  config: Config;
  onCambiar: () => void;
  onQuitar: () => void;
}) {
  const { t: tr } = useI18n();
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3 text-xs">
      <p className="text-muted-foreground">
        {tr("App de Meta")}:{" "}
        <span className="text-foreground">
          {config.appName ? `${config.appName} · ` : ""}
          <span className="font-mono">{config.appId}</span>
        </span>
        {" · "}
        {config.source === "org"
          ? <>
              {config.secretLast4 ? tr("guardada aquí (clave •••• {v0})", { v0: config.secretLast4 }) : tr("guardada aquí")}
              {!config.verifiedAt && `, ${tr("sin verificar")}`}
            </>
          : tr("de las variables del servidor")}
      </p>
      <div className="flex gap-2">
        <Button type="button" variant="outline" size="sm" onClick={onCambiar}>
          {tr("Cambiar app de Meta")}
        </Button>
        {config.source === "org" && (
          <Button type="button" variant="ghost" size="sm" onClick={onQuitar}>
            {tr("Quitar")}
          </Button>
        )}
      </div>
    </div>
  );
}

/**
 * 081 — App ID + Configuration ID + App Secret. El secreto se puede dejar
 * vacío para conservar el guardado, solo con el mismo App ID.
 */
function FormularioApp({
  config,
  puedeCancelar,
  onCancelar,
  onGuardada,
}: {
  config: Config;
  puedeCancelar: boolean;
  onCancelar: () => void;
  onGuardada: (verificada: boolean) => void | Promise<void>;
}) {
  const { t: tr } = useI18n();
  const deLaFila = config.source === "org";
  const [appId, setAppId] = useState(deLaFila ? (config.appId ?? "") : "");
  const [configId, setConfigId] = useState(deLaFila ? (config.configId ?? "") : "");
  const [secreto, setSecreto] = useState("");
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState("");

  const conservaSecreto = deLaFila && Boolean(config.secretLast4) && appId === config.appId;
  const valido =
    /^\d{1,32}$/.test(appId) && /^\d{1,32}$/.test(configId) && (secreto.trim() !== "" || conservaSecreto);
  const dominio = config.publicDomain || tr("tu-dominio");

  async function guardar(e: React.FormEvent) {
    e.preventDefault();
    if (!valido || guardando) return;
    setGuardando(true);
    setError("");
    try {
      const res = await fetch(API_APP, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ appId, configId, appSecret: secreto.trim() || null }),
      });
      const data = (await res.json().catch(() => null)) as
        | { verified?: boolean; error?: { message?: string } }
        | null;
      if (!res.ok) {
        setError(data?.error?.message ?? "No se pudo guardar la app.");
        return;
      }
      setSecreto("");
      await onGuardada(data?.verified === true);
    } catch {
      setError("Sin conexión con el servidor.");
    } finally {
      setGuardando(false);
    }
  }

  return (
    <form onSubmit={(e) => void guardar(e)} className="space-y-4" aria-label={tr("App de Meta")}>
      <ol className="list-decimal space-y-1 pl-5 text-xs text-muted-foreground">
        <li>
          {tr("En")}{" "}
          <a
            className="text-primary underline underline-offset-2"
            href="https://developers.facebook.com/apps/"
            target="_blank"
            rel="noreferrer"
          >
            developers.facebook.com/apps
          </a>{" "}
          {tr("abre tu app › Configuración › Básica: ahí están el App ID y la clave secreta.")}
        </li>
        <li>
          {tr("En Facebook Login para empresas › Configuraciones, crea una con la variación «WhatsApp Embedded Signup» y copia su ID.")}
        </li>
        <li>
          {tr("Agrega")} <code className="font-mono text-foreground">https://{dominio}</code>{" "}
          {tr("en «Dominios permitidos para el SDK de JavaScript» y en «URI de redireccionamiento de OAuth válidos», y")}{" "}
          <code className="font-mono text-foreground">{dominio}</code> {tr("en «Dominios de la app».")}
        </li>
      </ol>

      <div className="grid max-w-xl gap-3 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="meta-app-id">App ID</Label>
          <Input
            id="meta-app-id"
            inputMode="numeric"
            autoComplete="off"
            value={appId}
            disabled={guardando}
            onChange={(e) => setAppId(e.target.value.replace(/\D/g, ""))}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="meta-config-id">Configuration ID</Label>
          <Input
            id="meta-config-id"
            inputMode="numeric"
            autoComplete="off"
            value={configId}
            disabled={guardando}
            onChange={(e) => setConfigId(e.target.value.replace(/\D/g, ""))}
          />
        </div>
        <div className="space-y-1.5 sm:col-span-2">
          <Label htmlFor="meta-app-secret">{tr("Clave secreta de la app")}</Label>
          <Input
            id="meta-app-secret"
            type="password"
            autoComplete="off"
            value={secreto}
            disabled={guardando}
            placeholder={conservaSecreto ? tr("•••• {v0} (déjala vacía para conservarla)", { v0: config.secretLast4 }) : ""}
            onChange={(e) => setSecreto(e.target.value)}
          />
          <p className="text-xs text-muted-foreground">
            {tr("Se guarda cifrada y solo se usa para «Conectar con Meta». La firma de los webhooks sigue con la variable META_APP_SECRET del servidor.")}
          </p>
        </div>
      </div>

      {error && (
        <p role="alert" className="rounded-lg border border-danger-soft bg-danger-tint p-3 text-danger-text">
          <TriangleAlert className="mr-1 inline h-4 w-4" /> {systemText(tr.locale, error)}
        </p>
      )}

      <div className="flex gap-2">
        <Button type="submit" disabled={!valido || guardando}>
          {guardando ? tr("Comprobando con Meta…") : tr("Guardar app de Meta")}
        </Button>
        {puedeCancelar && (
          <Button type="button" variant="ghost" disabled={guardando} onClick={onCancelar}>
            {tr("Cancelar")}
          </Button>
        )}
      </div>
    </form>
  );
}
