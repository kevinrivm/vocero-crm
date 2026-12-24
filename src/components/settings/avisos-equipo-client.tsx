"use client";

import { useCallback, useState } from "react";
import { Plus, X } from "lucide-react";
import { useI18n } from "@/components/i18n-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { useCargar } from "@/components/use-cargar";
import { systemText } from "@/lib/i18n";
import type { MessageKey } from "@/lib/i18n";

/**
 * 086 — Ajustes → Avisos: a qué WhatsApp del equipo le llega que un cliente
 * necesita a una persona. Solo existe con la bandera `AVISOS_EQUIPO`.
 */

type Ajustes = {
  enabled: boolean;
  phones: string[];
  templateId: string | null;
  onHandoff: boolean;
  onWaiting: boolean;
  onBooking: boolean;
  includeExcerpt: boolean;
};
type Plantilla = { id: string; name: string; language: string; status: string };
type Estado = "pendiente" | "enviando" | "enviado" | "fallido" | "incierto" | "omitido";
type Reciente = { id: string; reason: string; phone: string; status: Estado; error: string | null; at: string; conversationId: string };
type Vista = { agenda: boolean; settings: Ajustes; templates: Plantilla[]; recent: Reciente[] };

const RUTA = "/api/settings/team-alerts";
const MAX_NUMEROS = 5;

const ESTADO: Record<Estado, { label: MessageKey; variant: "secondary" | "success" | "warning" | "destructive" }> = {
  pendiente: { label: "Por enviar", variant: "secondary" },
  enviando: { label: "Enviando", variant: "secondary" },
  enviado: { label: "Enviado", variant: "success" },
  fallido: { label: "Falló", variant: "destructive" },
  incierto: { label: "Sin confirmar", variant: "warning" },
  omitido: { label: "No se envió", variant: "secondary" },
};

/** Siempre hay al menos una casilla para el número. */
const aFormulario = (s: Ajustes): Ajustes => ({ ...s, phones: s.phones.length ? s.phones : [""] });

async function mensajeDeError(res: Response | null): Promise<string | null> {
  const body = (await res?.json().catch(() => null)) as { error?: { message?: string } } | null;
  return body?.error?.message ?? null;
}

export function AvisosEquipoClient() {
  const { t: tr } = useI18n();
  const [vista, setVista] = useState<Vista | null>(null);
  const [form, setForm] = useState<Ajustes | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);

  const cargar = useCallback(async () => {
    const res = await fetch(RUTA).catch(() => null);
    if (!res?.ok) {
      setError((await mensajeDeError(res)) ?? "No se pudieron cargar los avisos");
      return;
    }
    const datos = (await res.json()) as Vista;
    setVista(datos);
    // Una carga que llega tarde no pisa lo que la persona ya está cambiando.
    setForm((f) => f ?? aFormulario(datos.settings));
  }, []);
  useCargar(cargar);

  async function correr(accion: () => Promise<void>) {
    setOcupado(true);
    setError(null);
    setAviso(null);
    await accion();
    setOcupado(false);
  }

  const guardar = () =>
    correr(async () => {
      const res = await fetch(RUTA, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...form, phones: form!.phones.map((p) => p.trim()).filter(Boolean) }),
      }).catch(() => null);
      if (!res?.ok) return setError((await mensajeDeError(res)) ?? "No se pudo guardar");
      const datos = (await res.json()) as Vista;
      setVista(datos);
      setForm(aFormulario(datos.settings));
      setAviso(tr("Guardado."));
    });

  const crearPlantilla = () =>
    correr(async () => {
      const res = await fetch(`${RUTA}/template`, { method: "POST" }).catch(() => null);
      if (!res?.ok) return setError((await mensajeDeError(res)) ?? "No se pudo crear la plantilla");
      const { template } = (await res.json()) as { template: Plantilla };
      setVista((v) => v && { ...v, templates: [template, ...v.templates] });
      setForm((f) => f && { ...f, templateId: template.id });
      setAviso(tr("Plantilla enviada a Meta. Cuando la apruebe podrás encender los avisos."));
    });

  const probar = () =>
    correr(async () => {
      const res = await fetch(`${RUTA}/test`, { method: "POST" }).catch(() => null);
      if (!res?.ok) return setError((await mensajeDeError(res)) ?? "No se pudo enviar la prueba");
      const { results } = (await res.json()) as { results: { phone: string; ok: boolean; error: string | null }[] };
      const mal = results.filter((r) => !r.ok);
      if (mal.length) return setError(mal.map((r) => `${r.phone}: ${systemText(tr.locale, r.error)}`).join(" · "));
      setAviso(tr("Meta aceptó la prueba. Revisa que haya llegado a tu WhatsApp."));
    });

  const errorVisible = error ? (
    <p className="text-sm text-danger-text" role="alert">
      {systemText(tr.locale, error)}
    </p>
  ) : null;

  if (!form || !vista) {
    return errorVisible ?? <p className="text-sm text-muted-foreground">{tr("Cargando…")}</p>;
  }

  const cambiar = (c: Partial<Ajustes>) => setForm({ ...form, ...c });
  const elegida = vista.templates.find((t) => t.id === form.templateId);
  const motivos: { campo: "onHandoff" | "onWaiting" | "onBooking"; titulo: MessageKey; detalle: MessageKey }[] = [
    {
      campo: "onHandoff",
      titulo: "Un cliente necesita a una persona",
      detalle: "Lo pidió, el agente no pudo resolverlo o quiere cancelar una cita.",
    },
    { campo: "onWaiting", titulo: "Un cliente lleva 15 minutos esperando", detalle: "Nadie del equipo le ha contestado." },
  ];
  if (vista.agenda) {
    motivos.push({
      campo: "onBooking",
      titulo: "El agente agendó o movió una cita",
      detalle: "Las que agenda una persona del equipo no avisan.",
    });
  }

  return (
    <div className="max-w-3xl space-y-6" data-avisos-equipo>
      <Card>
        <CardHeader>
          <div className="flex items-start justify-between gap-4">
            <CardTitle>{tr("Avisos por WhatsApp")}</CardTitle>
            <Switch checked={form.enabled} onCheckedChange={(enabled) => cambiar({ enabled })} label={tr("Avisos por WhatsApp")} />
          </div>
          <CardDescription>
            {tr("Te escribimos a otro número cuando un cliente te necesita, con el enlace a su conversación. Meta cobra cada aviso como un mensaje de plantilla.")}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          <div className="space-y-2">
            <Label htmlFor="aviso-numero-0">{tr("Números que reciben los avisos")}</Label>
            {form.phones.map((phone, i) => (
              <div key={i} className="flex gap-2">
                <Input
                  id={`aviso-numero-${i}`}
                  aria-label={tr("Número {n}", { n: i + 1 })}
                  value={phone}
                  inputMode="tel"
                  autoComplete="off"
                  placeholder="52 55 0000 0000"
                  onChange={(e) => cambiar({ phones: form.phones.map((p, j) => (j === i ? e.target.value : p)) })}
                />
                {form.phones.length > 1 ? (
                  <Button
                    variant="outline"
                    aria-label={tr("Quitar número {n}", { n: i + 1 })}
                    onClick={() => cambiar({ phones: form.phones.filter((_, j) => j !== i) })}
                  >
                    <X className="h-4 w-4" aria-hidden />
                  </Button>
                ) : null}
              </div>
            ))}
            <p className="text-xs text-muted-foreground">
              {tr("Con código de país: 52 para México. Usa un número distinto al que atiende a tus clientes.")}
            </p>
            {form.phones.length < MAX_NUMEROS ? (
              <Button variant="outline" onClick={() => cambiar({ phones: [...form.phones, ""] })}>
                <Plus className="mr-1 h-4 w-4" aria-hidden />
                {tr("Agregar número")}
              </Button>
            ) : null}
          </div>

          <div className="space-y-2">
            <Label htmlFor="aviso-plantilla">{tr("Plantilla del aviso")}</Label>
            {vista.templates.length ? (
              <select
                id="aviso-plantilla"
                value={form.templateId ?? ""}
                onChange={(e) => cambiar({ templateId: e.target.value || null })}
                className="h-9 w-full rounded-md border border-input bg-card px-2 text-sm"
              >
                <option value="">{tr("Elige una plantilla")}</option>
                {vista.templates.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name} ({t.language})
                  </option>
                ))}
              </select>
            ) : (
              <Button id="aviso-plantilla" variant="outline" onClick={crearPlantilla} disabled={ocupado}>
                {tr("Crear plantilla")}
              </Button>
            )}
            <p className="text-xs text-muted-foreground">
              {elegida && elegida.status !== "approved"
                ? tr("Meta todavía no la aprueba. Revisa su estado en Ajustes → Plantillas.")
                : tr("Meta tiene que aprobar el texto. Lleva tres variables: motivo, cliente y enlace.")}
            </p>
          </div>

          <div className="space-y-4">
            <p className="text-sm font-semibold">{tr("Cuándo avisar")}</p>
            {motivos.map((m) => (
              <Fila key={m.campo} titulo={tr(m.titulo)} detalle={tr(m.detalle)} valor={form[m.campo]} cambiar={(v) => cambiar({ [m.campo]: v })} />
            ))}
            <Fila
              titulo={tr("Incluir lo último que escribió el cliente")}
              detalle={tr("El texto se verá en las notificaciones de esos teléfonos.")}
              valor={form.includeExcerpt}
              cambiar={(includeExcerpt) => cambiar({ includeExcerpt })}
            />
          </div>

          {errorVisible}
          {aviso ? (
            <p className="text-sm text-success-text" role="status">
              {aviso}
            </p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <Button onClick={guardar} disabled={ocupado}>
              {tr("Guardar")}
            </Button>
            <Button variant="outline" onClick={probar} disabled={ocupado || !vista.settings.phones.length}>
              {tr("Enviar prueba")}
            </Button>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{tr("Actividad reciente")}</CardTitle>
          <CardDescription>{tr("Los últimos diez avisos. Si alguno no salió, aquí dice por qué.")}</CardDescription>
        </CardHeader>
        <CardContent>
          {vista.recent.length === 0 ? (
            <p className="text-sm text-muted-foreground">{tr("Todavía no hay avisos.")}</p>
          ) : (
            <ul className="divide-y">
              {vista.recent.map((r) => (
                <li key={r.id} className="flex flex-wrap items-start justify-between gap-2 py-3 text-sm">
                  <div className="min-w-0">
                    <a className="underline" href={`/inbox?conversation=${r.conversationId}`}>
                      {r.reason}
                    </a>
                    <p className="text-xs text-muted-foreground">
                      {r.phone}, {new Date(r.at).toLocaleString(tr.intl)}
                    </p>
                    {r.error ? <p className="text-xs text-danger-text">{systemText(tr.locale, r.error)}</p> : null}
                  </div>
                  <Badge variant={ESTADO[r.status].variant}>{tr(ESTADO[r.status].label)}</Badge>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function Fila({ titulo, detalle, valor, cambiar }: { titulo: string; detalle: string; valor: boolean; cambiar: (v: boolean) => void }) {
  return (
    <div className="flex items-start justify-between gap-4">
      <div className="min-w-0">
        <p className="text-sm">{titulo}</p>
        <p className="text-xs text-muted-foreground">{detalle}</p>
      </div>
      <Switch size="sm" checked={valor} onCheckedChange={cambiar} label={titulo} />
    </div>
  );
}
