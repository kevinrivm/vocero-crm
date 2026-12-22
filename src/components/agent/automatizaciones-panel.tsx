"use client";

/**
 * 085 — Agente → Automatizaciones: qué hay, encenderlas o apagarlas, probarlas
 * sobre conversaciones reales, el horario en que escriben y lo programado.
 *
 * Con la bandera `AUTOMATIZACIONES` apagada, `/api/automations` da 404 y la
 * tarjeta no se dibuja. Un `member` la ve, sin los controles: el servidor le
 * contestaría 403.
 */
import { useCallback, useState } from "react";
import { CalendarClock, Pencil, Plus, ScanSearch, Sparkles, Trash2, X } from "lucide-react";
import { AutomatizacionForm } from "@/components/agent/automatizacion-form";
import { useI18n } from "@/components/i18n-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { useCargar } from "@/components/use-cargar";
import { useEvents } from "@/components/use-events";
import {
  ciudadDeZona,
  diaCorto,
  errorDelServidor,
  fechaCorta,
  ESTADOS_DE_ATENCION,
  fechaDeSeguimiento,
  pideAtencion,
  type AutomatizacionDto,
  type PoliticaDto,
  type SeguimientoDto,
} from "@/lib/automatizaciones";
import type { TemplateDto } from "@/lib/types";

const JSON_HEADERS = { "content-type": "application/json" };

type Estimacion = { candidates: number; estimatedTokens: { input: number; output: number } };
type Resultado = {
  candidates: number;
  judged: number;
  wouldSchedule: number;
  examples: {
    conversationId: string;
    contactName: string;
    day: string;
    reason: string;
    signal: string;
    plannedText: string | null;
  }[];
  discardedReasons: Record<string, number>;
};

export function AutomatizacionesPanel({ puedeConfigurar }: { puedeConfigurar: boolean }) {
  const { t: tr, text, plural, intl } = useI18n();
  const [autos, setAutos] = useState<AutomatizacionDto[] | null>(null);
  const [programados, setProgramados] = useState<SeguimientoDto[]>([]);
  const [atencion, setAtencion] = useState<SeguimientoDto[]>([]);
  const [zona, setZona] = useState("UTC");
  const [politica, setPolitica] = useState<PoliticaDto | null>(null);
  const [plantillas, setPlantillas] = useState<TemplateDto[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState<string | null>(null);
  /** El id de la que se edita, "nueva" o null. */
  const [editando, setEditando] = useState<string | null>(null);
  const [probando, setProbando] = useState<string | null>(null);

  const cargar = useCallback(async () => {
    const res = await fetch("/api/automations").catch(() => null);
    // Un corte de red no borra lo que ya se ve; un 404 (bandera apagada), sí.
    if (!res) return;
    if (!res.ok) {
      setAutos(null);
      return;
    }
    const data = (await res.json()) as { automations: AutomatizacionDto[] };
    const [p, a, c, t] = await Promise.all([
      fetch("/api/followups?status=programado&limit=20").catch(() => null),
      fetch(`/api/followups?status=${ESTADOS_DE_ATENCION.join(",")}&limit=20`).catch(() => null),
      fetch("/api/automations/catalog").catch(() => null),
      fetch("/api/templates").catch(() => null),
    ]);
    setAutos(data.automations);
    if (p?.ok) {
      const d = (await p.json()) as { followups: SeguimientoDto[]; timezone: string };
      setProgramados(d.followups);
      setZona(d.timezone);
    }
    if (a?.ok) {
      const d = (await a.json()) as { followups: SeguimientoDto[] };
      setAtencion(d.followups.filter((s) => pideAtencion(s)).slice(0, 10));
    }
    if (c?.ok) setPolitica(((await c.json()) as { policy: PoliticaDto }).policy);
    if (t?.ok) setPlantillas(((await t.json()) as { templates: TemplateDto[] }).templates);
  }, []);

  useCargar(cargar);
  useEvents({ onFollowupUpdated: () => void cargar() });

  async function pedir(clave: string, porDefecto: string, ruta: string, init: RequestInit): Promise<boolean> {
    setOcupado(clave);
    setError(null);
    const res = await fetch(ruta, init).catch(() => null);
    if (!res?.ok) setError((await errorDelServidor(res)) ?? porDefecto);
    setOcupado(null);
    await cargar();
    return res?.ok === true;
  }

  function cambiar(a: AutomatizacionDto, encender: boolean) {
    if (
      encender &&
      !window.confirm(
        tr(
          "¿Encender «{v0}»? Desde ahora la IA lee las conversaciones que se enfrían y les escribe a tus clientes reales cuando sus instrucciones lo digan.",
          { v0: a.name },
        ),
      )
    ) {
      return;
    }
    // Al apagarla, lo que ya había programado tampoco sale.
    void pedir(a.id, tr("No se pudo cambiar la automatización"), `/api/automations/${a.id}/${encender ? "enable" : "pause"}`, {
      method: "POST",
      headers: JSON_HEADERS,
      body: JSON.stringify(encender ? {} : { cancelScheduled: true }),
    });
  }

  function borrar(a: AutomatizacionDto) {
    if (!window.confirm(tr("¿Borrar «{v0}»? Lo que tenga programado ya no sale.", { v0: a.name }))) return;
    void pedir(a.id, tr("No se pudo borrar la automatización"), `/api/automations/${a.id}`, { method: "DELETE" });
  }

  if (autos === null) return null;
  // Las que vigilan solas, y al final la de los seguimientos que programa una
  // persona (existe desde el primero): ahí se elige su plantilla.
  const aMano = (a: AutomatizacionDto) => a.trigger === "manual";
  const visibles = [...autos.filter((a) => !aMano(a)), ...autos.filter(aMano)];
  const terminarEdicion = () => {
    setEditando(null);
    void cargar();
  };

  return (
    <Card className="lg:col-span-2" data-automatizaciones>
      <CardHeader>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 basis-64">
            <CardTitle>{tr("Automatizaciones")}</CardTitle>
            <CardDescription>
              {tr(
                "La IA retoma sola las conversaciones que se enfriaron cuando vale la pena: el cliente dijo «te pago el viernes» y el viernes le escribe. Nunca a quien pidió que no le escriban.",
              )}
            </CardDescription>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {programados.length > 0 && (
              <Badge className="whitespace-nowrap" variant="secondary">
                {plural(programados.length, { one: "{count} programado", other: "{count} programados" })}
              </Badge>
            )}
            {puedeConfigurar && editando !== "nueva" && (
              <Button size="sm" variant="outline" onClick={() => setEditando("nueva")}>
                <Plus className="mr-1 h-3.5 w-3.5" aria-hidden />
                {tr("Nueva automatización")}
              </Button>
            )}
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {error && (
          <p
            role="alert"
            className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
          >
            {text(error)}
          </p>
        )}

        {editando === "nueva" && (
          <AutomatizacionForm
            automatizacion={null}
            plantillas={plantillas}
            onCerrar={() => setEditando(null)}
            onGuardada={terminarEdicion}
          />
        )}

        <ul className="space-y-2">
          {visibles.map((a) => {
            const faltan = a.readiness.filter((r) => !r.ok);
            if (editando === a.id) {
              return (
                <li key={a.id}>
                  <AutomatizacionForm
                    automatizacion={a}
                    plantillas={plantillas}
                    onCerrar={() => setEditando(null)}
                    onGuardada={terminarEdicion}
                  />
                </li>
              );
            }
            return (
              <li key={a.id} className="rounded-lg border p-3" data-automatizacion={a.id}>
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-sm font-medium">{aMano(a) ? tr("Seguimientos a mano") : a.name}</p>
                    <p className="text-xs text-muted-foreground">
                      {aMano(a)
                        ? tr("Los que tu equipo programa desde un chat de la Bandeja")
                        : tr("Revisa el chat cuando el cliente lleva {v0} h sin responder", { v0: a.triggerParams.horas ?? 3 })}
                    </p>
                    {a.objective && <p className="mt-1 text-xs">{a.objective}</p>}
                  </div>
                  {!aMano(a) && (
                    <Switch
                      checked={a.enabled}
                      disabled={!puedeConfigurar || ocupado === a.id}
                      onCheckedChange={(v) => cambiar(a, v)}
                      label={tr("Automatización «{v0}» encendida", { v0: a.name })}
                    />
                  )}
                </div>
                <p className="mt-2 text-xs text-muted-foreground">
                  {tr("Programados: {v0} · Últimos 7 días: {v1} enviados, {v2} descartados", {
                    v0: a.stats.programados,
                    v1: a.stats.enviados7d,
                    v2: a.stats.descartados7d,
                  })}
                  {a.template ? ` · ${a.template.name}` : ""}
                </p>
                {faltan.length > 0 && (
                  <ul className="mt-2 space-y-1">
                    {faltan.map((r) => (
                      <li key={r.code} className="text-xs text-warning-text">
                        {text(r.message)}
                      </li>
                    ))}
                  </ul>
                )}
                {puedeConfigurar && (
                  <div className="mt-2 flex flex-wrap gap-1">
                    {!aMano(a) && (
                      <Button
                        size="sm"
                        variant="ghost"
                        className="h-7 px-2"
                        onClick={() => setProbando(probando === a.id ? null : a.id)}
                      >
                        <ScanSearch className="mr-1 h-3.5 w-3.5" aria-hidden />
                        {tr("Vista previa")}
                      </Button>
                    )}
                    <Button size="sm" variant="ghost" className="h-7 px-2" onClick={() => setEditando(a.id)}>
                      <Pencil className="mr-1 h-3.5 w-3.5" aria-hidden />
                      {tr("Editar")}
                    </Button>
                    {a.origin !== "fabrica" && (
                      <Button
                        size="sm"
                        variant="ghost"
                        className="h-7 px-2"
                        disabled={ocupado === a.id}
                        onClick={() => borrar(a)}
                      >
                        <Trash2 className="mr-1 h-3.5 w-3.5" aria-hidden />
                        {tr("Borrar")}
                      </Button>
                    )}
                  </div>
                )}
                {probando === a.id && <VistaPrevia id={a.id} />}
              </li>
            );
          })}
          {visibles.length === 0 && editando !== "nueva" && (
            <li className="rounded-lg border border-dashed p-4 text-center text-xs text-muted-foreground">
              <Sparkles className="mx-auto mb-2 h-4 w-4" aria-hidden />
              {tr("Todavía no tienes automatizaciones. Crea la primera: nace apagada y puedes probarla antes de encenderla.")}
            </li>
          )}
        </ul>

        {atencion.length > 0 && (
          <div>
            <p className="mb-1 text-xs font-medium">{tr("Necesitan atención")}</p>
            <ul className="space-y-1">
              {atencion.map((s) => (
                <li key={s.id} className="text-xs text-muted-foreground">
                  <a className="underline" href={`/inbox?conversation=${s.conversationId}`}>
                    {s.contact.name ?? s.contact.phone}
                  </a>{" "}
                  — {text(s.statusReasonText ?? "")}
                </li>
              ))}
            </ul>
          </div>
        )}

        {programados.length > 0 && (
          <div>
            <p className="mb-1 text-xs font-medium">{tr("Próximos seguimientos")}</p>
            <ul className="space-y-1">
              {programados.map((s) => (
                <li key={s.id} className="flex items-start justify-between gap-2 text-xs">
                  <span className="min-w-0">
                    <CalendarClock className="mr-1 inline h-3 w-3" aria-hidden />
                    <span className="font-medium">{fechaDeSeguimiento(s.dueAt, zona, intl)}</span> ·{" "}
                    <a className="underline" href={`/inbox?conversation=${s.conversationId}`}>
                      {s.contact.name ?? s.contact.phone}
                    </a>
                    {s.reason ? ` — ${s.reason}` : ""}
                    {s.signal ? <span className="text-muted-foreground"> («{s.signal}»)</span> : null}
                  </span>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-6 shrink-0 px-2"
                    disabled={ocupado === s.id}
                    onClick={() =>
                      void pedir(s.id, tr("No se pudo cancelar el seguimiento"), `/api/followups/${s.id}/cancel`, {
                        method: "POST",
                      })
                    }
                  >
                    <X className="mr-1 h-3 w-3" aria-hidden />
                    {tr("Cancelar")}
                  </Button>
                </li>
              ))}
            </ul>
          </div>
        )}

        {politica && !politica.timezoneConfirmed && visibles.length > 0 && (
          <p className="text-xs text-warning-text">
            {tr("Falta confirmar la zona horaria de tu negocio: elígela en «Cambiar horario» antes de encender.")}
          </p>
        )}
        {politica && (
          <Horario
            // El guardado manda: al cambiar, el formulario se vuelve a armar.
            key={JSON.stringify(politica)}
            politica={politica}
            puedeConfigurar={puedeConfigurar}
            onGuardar={(p) =>
              pedir("politica", tr("No se pudo guardar el horario"), "/api/automations/policy", {
                method: "PUT",
                headers: JSON_HEADERS,
                body: JSON.stringify(p),
              })
            }
          />
        )}
      </CardContent>
    </Card>
  );
}

/** Cuándo salen y cuántos por cliente: vale para todas las automatizaciones. */
function Horario({
  politica,
  puedeConfigurar,
  onGuardar,
}: {
  politica: PoliticaDto;
  puedeConfigurar: boolean;
  onGuardar: (p: Partial<PoliticaDto>) => Promise<boolean>;
}) {
  const { t: tr, intl } = useI18n();
  const [form, setForm] = useState({
    ...politica,
    // Sin confirmar, se propone la de este navegador: casi siempre es la del negocio.
    timezone: politica.timezoneConfirmed ? politica.timezone : Intl.DateTimeFormat().resolvedOptions().timeZone,
  });
  const zonas = [...new Set([form.timezone, politica.timezone, ...Intl.supportedValuesOf("timeZone")])].sort();
  const [abierto, setAbierto] = useState(false);
  const alternar = (d: number) =>
    setForm({ ...form, days: form.days.includes(d) ? form.days.filter((x) => x !== d) : [...form.days, d].sort() });

  return (
    <div className="border-t pt-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground">
          {tr("Salen de {v0} a {v1} ({v2}), hora de {v4}; como mucho {v3} por semana a cada cliente.", {
            v4: ciudadDeZona(politica.timezone),
            v0: politica.hoursStart,
            v1: politica.hoursEnd,
            v2: politica.days.map((d) => diaCorto(d, intl)).join(", "),
            v3: politica.maxPerWeek,
          })}
        </p>
        {puedeConfigurar && (
          <Button size="sm" variant="ghost" className="h-7 px-2" aria-expanded={abierto} onClick={() => setAbierto(!abierto)}>
            {tr("Cambiar horario")}
          </Button>
        )}
      </div>
      {abierto && (
        <form
          className="mt-3 space-y-3 rounded-lg border bg-subtle p-3"
          onSubmit={(e) => {
            e.preventDefault();
            void onGuardar({
              hoursStart: form.hoursStart,
              hoursEnd: form.hoursEnd,
              days: form.days,
              maxPerWeek: form.maxPerWeek,
              timezone: form.timezone,
            });
          }}
        >
          <div className="flex flex-wrap gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="pol-desde">{tr("Desde")}</Label>
              <Input
                id="pol-desde"
                type="time"
                required
                value={form.hoursStart}
                onChange={(e) => setForm({ ...form, hoursStart: e.target.value })}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="pol-hasta">{tr("Hasta")}</Label>
              <Input
                id="pol-hasta"
                type="time"
                required
                value={form.hoursEnd}
                onChange={(e) => setForm({ ...form, hoursEnd: e.target.value })}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="pol-semana">{tr("Máximo por semana a cada cliente")}</Label>
              <Input
                id="pol-semana"
                type="number"
                min={1}
                max={3}
                required
                className="w-20"
                value={form.maxPerWeek}
                onChange={(e) => setForm({ ...form, maxPerWeek: Number(e.target.value) })}
              />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="pol-zona">{tr("Zona horaria")}</Label>
            <select
              id="pol-zona"
              className="flex h-9 w-full max-w-xs rounded-md border border-input bg-card px-3 py-1 text-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              value={form.timezone}
              onChange={(e) => setForm({ ...form, timezone: e.target.value })}
            >
              {zonas.map((z) => (
                <option key={z} value={z}>
                  {z.replaceAll("_", " ")}
                </option>
              ))}
            </select>
            <p className="text-xs text-text-3">{tr("Es la de todo el negocio: también la usan la agenda y Resultados.")}</p>
          </div>
          <div role="group" aria-label={tr("Días en que se puede escribir")} className="flex flex-wrap gap-1.5">
            {[1, 2, 3, 4, 5, 6, 7].map((d) => (
              <Button
                key={d}
                type="button"
                size="sm"
                variant={form.days.includes(d) ? "default" : "outline"}
                aria-pressed={form.days.includes(d)}
                onClick={() => alternar(d)}
              >
                {diaCorto(d, intl)}
              </Button>
            ))}
          </div>
          <Button type="submit" size="sm" disabled={form.days.length === 0}>
            {tr("Guardar horario")}
          </Button>
        </form>
      )}
    </div>
  );
}

/**
 * Qué habría hecho con las conversaciones recientes. Primero cuenta y estima
 * (gratis); leerlas gasta tokens del negocio, así que lo confirma una persona.
 */
function VistaPrevia({ id }: { id: string }) {
  const { t: tr, text, intl } = useI18n();
  const [estimacion, setEstimacion] = useState<Estimacion | null>(null);
  const [resultado, setResultado] = useState<Resultado | null>(null);
  const [corriendo, setCorriendo] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const numero = (n: number) => new Intl.NumberFormat(intl).format(n);

  const pedir = useCallback(
    async (confirmCost: boolean) => {
      const res = await fetch(`/api/automations/${id}/preview`, {
        method: "POST",
        headers: JSON_HEADERS,
        body: JSON.stringify({ confirmCost }),
      }).catch(() => null);
      if (!res?.ok) {
        setError((await errorDelServidor(res)) ?? "No se pudo hacer la vista previa");
        return null;
      }
      return (await res.json()) as unknown;
    },
    [id],
  );
  const estimar = useCallback(async () => {
    const d = (await pedir(false)) as Estimacion | null;
    if (d) setEstimacion(d);
  }, [pedir]);
  useCargar(estimar);

  async function correr() {
    setCorriendo(true);
    setError(null);
    const d = (await pedir(true)) as Resultado | null;
    if (d) setResultado(d);
    setCorriendo(false);
  }

  return (
    <div className="mt-2 rounded-md border bg-subtle p-3 text-xs" data-vista-previa>
      {error && (
        <p role="alert" className="text-destructive">
          {text(error)}
        </p>
      )}
      {!estimacion && !error && <p className="text-muted-foreground">{tr("Contando conversaciones…")}</p>}
      {estimacion && !resultado && estimacion.candidates === 0 && (
        <p>{tr("No hay conversaciones de los últimos 7 días que cumplan las condiciones.")}</p>
      )}
      {estimacion && !resultado && estimacion.candidates > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p>
            {tr(
              "Leería {v0} conversaciones de los últimos 7 días (unos {v1} tokens de tu proveedor de IA). No le escribe a nadie.",
              {
                v0: numero(estimacion.candidates),
                v1: numero(estimacion.estimatedTokens.input + estimacion.estimatedTokens.output),
              },
            )}
          </p>
          <Button size="sm" disabled={corriendo} onClick={() => void correr()}>
            {corriendo ? tr("Leyendo…") : tr("Probar ahora")}
          </Button>
        </div>
      )}
      {resultado && (
        <div className="space-y-2">
          <p className="font-medium">
            {tr("Leyó {v0} conversaciones y habría escrito en {v1}.", { v0: resultado.judged, v1: resultado.wouldSchedule })}
          </p>
          <ul className="space-y-2">
            {resultado.examples.map((e) => (
              <li key={e.conversationId}>
                <a className="font-medium underline" href={`/inbox?conversation=${e.conversationId}`}>
                  {e.contactName}
                </a>{" "}
                · {fechaCorta(e.day, intl)} — {e.reason}
                {e.signal ? <span className="text-muted-foreground"> («{e.signal}»)</span> : null}
                {e.plannedText && <p className="mt-0.5 rounded bg-card p-2">{e.plannedText}</p>}
              </li>
            ))}
          </ul>
          {Object.keys(resultado.discardedReasons).length > 0 && (
            <div>
              <p className="font-medium">{tr("Por qué no escribiría en las demás")}</p>
              <ul className="text-muted-foreground">
                {Object.entries(resultado.discardedReasons).map(([motivo, n]) => (
                  <li key={motivo}>
                    {n} · {/^(error:|juicio_)/.test(motivo) ? tr("la IA no pudo leerla") : motivo}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
