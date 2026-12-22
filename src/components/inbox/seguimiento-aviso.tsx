"use client";

/**
 * 085 — En la Bandeja: el aviso de un seguimiento programado (con Cancelar) o
 * que no salió, arriba del compositor, y la sección del panel del contacto
 * para programar uno a mano o marcar «No escribirle».
 *
 * Con la bandera `AUTOMATIZACIONES` apagada las rutas dan 404 y no se dibuja
 * nada. `rev` sube con cada `followup.updated` de esta conversación.
 */
import { useCallback, useRef, useState } from "react";
import { CalendarClock, X } from "lucide-react";
import { useI18n } from "@/components/i18n-provider";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { useCargar } from "@/components/use-cargar";
import { errorDelServidor, fechaDeSeguimiento, pideAtencion, type SeguimientoDto } from "@/lib/automatizaciones";

/**
 * La lista solo da 404 con la bandera apagada, y eso no cambia sin otro
 * despliegue: se recuerda para no preguntar en cada chat que se abre.
 */
let sinModulo = false;

type Lista = { followups: SeguimientoDto[]; timezone: string };

export function SeguimientoAviso({ conversationId, rev = 0 }: { conversationId: string; rev?: number }) {
  const { t: tr, text, intl } = useI18n();
  const [datos, setDatos] = useState<Lista | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const pedido = useRef(0);
  const cargar = useCallback(async () => {
    if (sinModulo) return;
    const mio = ++pedido.current;
    const res = await fetch(
      `/api/followups?conversationId=${encodeURIComponent(conversationId)}&status=programado,enviado,atencion,fallido,incierto&limit=3&rev=${rev}`
    ).catch(() => null);
    if (res?.status === 404) sinModulo = true;
    const lista = res?.ok ? ((await res.json()) as Lista) : null;
    // Dos cambios seguidos: vale la última pregunta, no la última respuesta.
    if (mio !== pedido.current) return;
    // El que no salió se enseña solo si es lo último que pasó con este chat.
    setDatos(lista && { ...lista, followups: lista.followups.filter((s, i) => s.status === "programado" || (i === 0 && pideAtencion(s))) });
  }, [conversationId, rev]);
  useCargar(cargar);

  const programado = datos?.followups.find((s) => s.status === "programado");
  const atencion = programado ? undefined : datos?.followups[0];
  if (!datos || (!programado && !atencion)) return null;

  async function cancelar(id: string) {
    setOcupado(true);
    setError(null);
    const res = await fetch(`/api/followups/${id}/cancel`, { method: "POST" }).catch(() => null);
    if (!res?.ok) setError((await errorDelServidor(res)) ?? tr("No se pudo cancelar el seguimiento"));
    setOcupado(false);
    await cargar();
  }

  if (programado) {
    return (
      <div
        className="flex items-start gap-2 border-b bg-brand-tint px-4 py-2 text-[12.5px]"
        data-seguimiento={programado.id}
      >
        <CalendarClock className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
        <p className="min-w-0 flex-1">
          <span className="font-semibold">
            {tr("Seguimiento programado: {v0}", { v0: fechaDeSeguimiento(programado.dueAt, datos.timezone, intl) })}
          </span>
          {programado.reason ? ` — ${programado.reason}` : ""}
          {programado.signal ? <span className="text-text-3"> («{programado.signal}»)</span> : null}
          <span className="block text-[11.5px] text-text-3">
            {tr("Se cancela solo si el cliente escribe o alguien le contesta antes.")}
          </span>
          {error && (
            <span role="alert" className="block text-[11.5px] text-destructive">
              {text(error)}
            </span>
          )}
        </p>
        <button
          type="button"
          disabled={ocupado}
          onClick={() => void cancelar(programado.id)}
          className="flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[12px] font-semibold text-brand-text hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
        >
          <X className="h-3 w-3" aria-hidden />
          {tr("Cancelar")}
        </button>
      </div>
    );
  }
  return (
    <div className="flex items-start gap-2 border-b bg-warning-tint px-4 py-2 text-[12.5px]" data-seguimiento-atencion>
      <CalendarClock className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
      <p className="min-w-0 flex-1">
        <span className="font-semibold">{tr("El seguimiento no salió:")}</span> {text(atencion!.statusReasonText ?? "")}
      </p>
    </div>
  );
}

/** Del panel del contacto. Ponerle `key={contactId}`: guarda estado propio. */
export function SeguimientosContacto({ contactId, conversationId }: { contactId: string; conversationId: string }) {
  const { t: tr, text } = useI18n();
  const [optOut, setOptOut] = useState<boolean | null>(null);
  const [abierto, setAbierto] = useState(false);
  const [dia, setDia] = useState("");
  const [hora, setHora] = useState("10:30");
  const [motivo, setMotivo] = useState("");
  const [ocupado, setOcupado] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const cargar = useCallback(async () => {
    if (sinModulo) return;
    const res = await fetch(`/api/contacts/${contactId}/followup-opt-out`).catch(() => null);
    setOptOut(res?.ok ? ((await res.json()) as { optOut: boolean }).optOut : null);
  }, [contactId]);
  useCargar(cargar);

  if (optOut === null) return null;

  async function cambiar(next: boolean) {
    setOcupado(true);
    setError(null);
    const res = await fetch(`/api/contacts/${contactId}/followup-opt-out`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ optOut: next }),
    }).catch(() => null);
    if (res?.ok) {
      setOptOut(next);
      if (next) setAbierto(false);
    } else setError((await errorDelServidor(res)) ?? tr("No se pudo guardar"));
    setOcupado(false);
  }

  async function programar(e: React.FormEvent) {
    e.preventDefault();
    setOcupado(true);
    setError(null);
    const res = await fetch("/api/followups", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ conversationId, day: dia, time: hora, reason: motivo }),
    }).catch(() => null);
    setOcupado(false);
    if (!res?.ok) {
      setError((await errorDelServidor(res)) ?? tr("No se pudo programar el seguimiento"));
      return;
    }
    setAbierto(false);
    setDia("");
    setMotivo("");
  }

  return (
    <section className="border-b p-4" data-seguimientos-contacto>
      <p className="kicker mb-2">{tr("Seguimientos")}</p>
      {!optOut && !abierto && (
        <Button size="sm" variant="secondary" className="mb-3" onClick={() => setAbierto(true)}>
          <CalendarClock className="mr-1.5 h-3.5 w-3.5" aria-hidden />
          {tr("Programar seguimiento")}
        </Button>
      )}
      {abierto && (
        <form onSubmit={(e) => void programar(e)} className="mb-3 space-y-2.5 rounded-md border bg-subtle p-3">
          <div className="flex gap-2">
            <div className="min-w-0 flex-1 space-y-1">
              <Label htmlFor="seg-dia">{tr("Día")}</Label>
              <Input id="seg-dia" type="date" required value={dia} onChange={(e) => setDia(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="seg-hora">{tr("Hora")}</Label>
              <Input id="seg-hora" type="time" required value={hora} onChange={(e) => setHora(e.target.value)} />
            </div>
          </div>
          <div className="space-y-1">
            <Label htmlFor="seg-motivo">{tr("Para qué")}</Label>
            <Input
              id="seg-motivo"
              required
              minLength={3}
              maxLength={160}
              value={motivo}
              placeholder={tr("p. ej. preguntarle si ya decidió")}
              onChange={(e) => setMotivo(e.target.value)}
            />
          </div>
          <p className="text-[11px] text-text-3">
            {tr("Ese día la IA lee la conversación y le escribe. Si ya pasaron 24 horas desde su último mensaje, sale la plantilla elegida en Agente → Automatizaciones; sin plantilla, no sale.")}
          </p>
          <div className="flex gap-2">
            <Button type="submit" size="sm" disabled={ocupado}>
              {tr("Programar")}
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setAbierto(false)}>
              {tr("Cancelar")}
            </Button>
          </div>
        </form>
      )}
      {error && (
        <p role="alert" className="mb-2 text-xs text-destructive">
          {text(error)}
        </p>
      )}
      <div className="flex items-center justify-between gap-3">
        <div>
          <p className="text-[13px] font-medium">{tr("No escribirle")}</p>
          <p className="text-[11px] text-text-3">
            {tr("Sin seguimientos automáticos. Si escribe, el agente le sigue contestando.")}
          </p>
        </div>
        <Switch size="sm" checked={optOut} disabled={ocupado} onCheckedChange={(v) => void cambiar(v)} label={tr("No escribirle")} />
      </div>
    </section>
  );
}
