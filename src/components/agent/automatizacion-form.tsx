"use client";

/**
 * 085 — Crear o editar una automatización de silencio. Es a propósito un
 * formulario y no un editor de flujos: el dueño lo dice en sus palabras y la
 * IA decide con eso. Nace apagada; encenderla es un paso aparte.
 */
import { useState } from "react";
import { useI18n } from "@/components/i18n-provider";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { errorDelServidor, type AutomatizacionDto, type VariableUi } from "@/lib/automatizaciones";
import { countVariables } from "@/lib/templates";
import type { TemplateDto } from "@/lib/types";

const SELECT =
  "flex h-9 w-full rounded-md border border-input bg-card px-3 py-1 text-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring";

export function AutomatizacionForm({
  automatizacion,
  plantillas,
  onCerrar,
  onGuardada,
}: {
  /** null = una nueva. */
  automatizacion: AutomatizacionDto | null;
  /** null = no se pudieron cargar: no se toca la que tenga. */
  plantillas: TemplateDto[] | null;
  onCerrar: () => void;
  onGuardada: () => void;
}) {
  const { t: tr, text } = useI18n();
  const a = automatizacion;
  /** Los que programa una persona: ni silencio que vigilar ni días que elegir. */
  const aMano = a?.trigger === "manual";
  const [nombre, setNombre] = useState(a?.name ?? tr("Retomar a quien quedó de confirmar"));
  const [objetivo, setObjetivo] = useState(
    a ? (a.objective ?? "") : tr("Que el cliente cumpla lo que dijo que haría: pagar, confirmar o mandar un dato."),
  );
  const [instrucciones, setInstrucciones] = useState(
    a
      ? (a.instructions ?? "")
      : tr(
          "Solo si el cliente dijo un día concreto para pagar, transferir o confirmar. Escríbele ese día a media mañana, corto y amable: recuérdale lo que quería y ofrécele ayuda para terminar. Si ya pagó, si dijo que no le interesa o si se quejó, no.",
        ),
  );
  const [horas, setHoras] = useState(String(a?.triggerParams.horas ?? 3));
  const [dias, setDias] = useState(String(a?.maxDaysAhead ?? 14));
  const [plantillaId, setPlantillaId] = useState(a?.template?.id ?? "");
  const [variables, setVariables] = useState<VariableUi[]>(a?.templateVars ?? []);
  const [respaldo, setRespaldo] = useState(a?.fallbackText ?? "");
  const [conEquipo, setConEquipo] = useState(a?.conTraspaso != null);
  const [horasEquipo, setHorasEquipo] = useState(String(a?.conTraspaso?.horasSinEquipo ?? 6));
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Las aprobadas, y la que ya tenía aunque Meta la haya pausado: si no
  // apareciera, guardar otro campo se la quitaría sin avisar.
  const opciones = (plantillas ?? []).filter((p) => p.status === "approved" || p.id === a?.template?.id);
  const plantilla = opciones.find((p) => p.id === plantillaId) ?? null;
  const cuantas = plantilla ? countVariables(plantilla.body) : 0;
  const mapeo: VariableUi[] = Array.from({ length: cuantas }, (_, i) => variables[i] ?? { var: i === 0 ? "nombre" : "producto" });
  const cambiarVariable = (i: number, cambio: Partial<VariableUi>) =>
    setVariables(mapeo.map((v, j) => (j === i ? { ...v, ...cambio } : v)));

  const ETIQUETAS: Record<VariableUi["var"], string> = {
    nombre: tr("Nombre del cliente"),
    negocio: tr("Nombre del negocio"),
    producto: tr("Lo que quería (lo saca la IA)"),
    monto: tr("Monto del lead"),
    texto_fijo: tr("Un texto fijo"),
  };

  async function guardar(e: React.FormEvent) {
    e.preventDefault();
    if (guardando) return;
    setGuardando(true);
    setError(null);
    const cuerpo = {
      ...(aMano
        ? {}
        : {
            name: nombre,
            triggerParams: { horas: Number(horas) },
            maxDaysAhead: Number(dias),
            conTraspaso: conEquipo ? { horasSinEquipo: Number(horasEquipo) } : null,
          }),
      objective: objetivo,
      instructions: instrucciones,
      ...(plantillas
        ? {
            templateId: plantilla?.id ?? null,
            templateVars: mapeo.map((v) =>
              v.var === "texto_fijo" ? { var: v.var, value: v.value ?? "" } : { var: v.var, fallback: v.fallback ?? "" },
            ),
          }
        : {}),
      fallbackText: respaldo,
    };
    const res = await fetch(a ? `/api/automations/${a.id}` : "/api/automations", {
      method: a ? "PATCH" : "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(a ? cuerpo : { ...cuerpo, trigger: "silencio" }),
    }).catch(() => null);
    setGuardando(false);
    if (!res?.ok) {
      setError((await errorDelServidor(res)) ?? tr("No se pudo guardar la automatización"));
      return;
    }
    onGuardada();
  }

  return (
    <form
      onSubmit={(e) => void guardar(e)}
      className="space-y-4 rounded-lg border bg-subtle p-4"
      aria-label={a ? tr("Editar automatización") : tr("Nueva automatización")}
    >
      {!aMano && (
        <div className="space-y-1.5">
          <Label htmlFor="auto-nombre">{tr("Nombre")}</Label>
          <Input id="auto-nombre" value={nombre} maxLength={80} required onChange={(e) => setNombre(e.target.value)} />
        </div>
      )}
      <div className="space-y-1.5">
        <Label htmlFor="auto-objetivo">{tr("Qué quieres lograr")}</Label>
        <Textarea id="auto-objetivo" rows={2} value={objetivo} maxLength={500} onChange={(e) => setObjetivo(e.target.value)} />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="auto-instrucciones">{tr("Instrucciones para la IA")}</Label>
        <Textarea
          id="auto-instrucciones"
          rows={6}
          value={instrucciones}
          maxLength={4000}
          onChange={(e) => setInstrucciones(e.target.value)}
        />
        <p className="text-xs text-text-3">
          {tr("Como se lo dirías a un vendedor nuevo: cuándo sí escribir, cuándo no, qué día y con qué tono.")}
        </p>
      </div>
      {!aMano && (
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="auto-horas">{tr("Horas sin respuesta para revisar el chat")}</Label>
            <Input
              id="auto-horas"
              type="number"
              min={1}
              max={23}
              required
              value={horas}
              onChange={(e) => setHoras(e.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="auto-dias">{tr("Hasta cuántos días adelante puede programar")}</Label>
            <Input
              id="auto-dias"
              type="number"
              min={1}
              max={30}
              required
              value={dias}
              onChange={(e) => setDias(e.target.value)}
            />
          </div>
        </div>
      )}

      <div className="space-y-1.5">
        <Label htmlFor="auto-plantilla">{tr("Plantilla para cuando pasaron más de 24 horas")}</Label>
        <select
          id="auto-plantilla"
          className={SELECT}
          disabled={!plantillas}
          value={plantilla?.id ?? ""}
          onChange={(e) => {
            setPlantillaId(e.target.value);
            setVariables([]);
          }}
        >
          <option value="">{tr("Sin plantilla: solo escribe con la ventana abierta")}</option>
          {opciones.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        {!plantillas && (
          <p className="text-xs text-warning-text">{tr("No se pudieron cargar tus plantillas: la que tenía se queda igual.")}</p>
        )}
        {plantilla && <p className="rounded-md bg-card p-2.5 text-xs text-muted-foreground">{plantilla.body}</p>}
      </div>
      {mapeo.map((v, i) => (
        <div key={i} className="grid gap-2 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor={`auto-var-${i}`}>{tr("Qué va en {v0}", { v0: `{{${i + 1}}}` })}</Label>
            <select
              id={`auto-var-${i}`}
              className={SELECT}
              value={v.var}
              onChange={(e) => cambiarVariable(i, { var: e.target.value as VariableUi["var"] })}
            >
              {(Object.keys(ETIQUETAS) as VariableUi["var"][]).map((k) => (
                <option key={k} value={k}>
                  {ETIQUETAS[k]}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={`auto-valor-${i}`}>{v.var === "texto_fijo" ? tr("Texto") : tr("Si no se sabe, pon")}</Label>
            <Input
              id={`auto-valor-${i}`}
              maxLength={200}
              required={v.var === "texto_fijo"}
              value={(v.var === "texto_fijo" ? v.value : v.fallback) ?? ""}
              onChange={(e) =>
                cambiarVariable(i, v.var === "texto_fijo" ? { value: e.target.value } : { fallback: e.target.value })
              }
            />
          </div>
        </div>
      ))}

      <div className="space-y-1.5">
        <Label htmlFor="auto-respaldo">{tr("Texto de respaldo si la IA falla")}</Label>
        <Textarea
          id="auto-respaldo"
          rows={2}
          value={respaldo}
          maxLength={1000}
          placeholder={tr("Hola {nombre}, ¿pudiste revisarlo? Aquí sigo para ayudarte.")}
          onChange={(e) => setRespaldo(e.target.value)}
        />
      </div>

      {!aMano && (
        <div className="space-y-2">
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" checked={conEquipo} onChange={(e) => setConEquipo(e.target.checked)} />
            <span>{tr("También en chats que lleva una persona, si el equipo dejó de escribir")}</span>
          </label>
          {conEquipo && (
            <div className="space-y-1.5 pl-6">
              <Label htmlFor="auto-equipo">{tr("Horas sin que el equipo escriba")}</Label>
              <Input
                id="auto-equipo"
                type="number"
                min={2}
                max={23}
                required
                className="w-24"
                value={horasEquipo}
                onChange={(e) => setHorasEquipo(e.target.value)}
              />
            </div>
          )}
        </div>
      )}

      {error && (
        <p role="alert" className="text-xs text-destructive">
          {text(error)}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" disabled={guardando}>
          {guardando ? tr("Guardando…") : tr("Guardar")}
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={onCerrar}>
          {tr("Cancelar")}
        </Button>
      </div>
    </form>
  );
}
