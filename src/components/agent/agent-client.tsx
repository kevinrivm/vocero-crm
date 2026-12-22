"use client";

import { systemText } from "@/lib/i18n";

import { useI18n } from "@/components/i18n-provider";
import { SoloLectura } from "@/components/solo-lectura";

import { useCallback, useEffect, useState } from "react";
import { useCargar } from "@/components/use-cargar";
import Link from "next/link";
import { Plus, Sparkles, Trash2 } from "lucide-react";
import { AutomatizacionesPanel } from "@/components/agent/automatizaciones-panel";
import { BrainStatusCard } from "@/components/agent/brain-status-card";
import {
  cerebroSinSector,
  externalDown,
  type BrainHealthDto,
  type BrainStatusDto,
} from "@/lib/brain-status";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import {
  HERRAMIENTAS,
  ROLES,
  type ClaveHerramienta,
} from "@/lib/agent-roles";
import { SECTORES, sectorDe, type ClaveSector } from "@/lib/agent-sectores";

type Profile = {
  enabled: boolean;
  name: string;
  tone: string | null;
  instructions: string | null;
  escalationRules: string | null;
  greeting: string | null;
  /** 076 — Horas sin que el equipo escriba para que la IA vuelva sola; null = nunca. */
  reactivateAfterHours: number | null;
  /** 034 */
  role: string;
  /** 067 — Clave del catálogo (`src/lib/agent-sectores.ts`). */
  sector: string;
  tools: ClaveHerramienta[];
};

type KbEntry = {
  id: string;
  kind: "qa" | "block";
  question: string | null;
  answer: string | null;
  content: string | null;
};

export function AgentClient({ puedeConfigurar }: { puedeConfigurar: boolean }) {
  const { t: tr } = useI18n();

  const [profile, setProfile] = useState<Profile | null>(null);
  const [aiConfigured, setAiConfigured] = useState(true);
  const [aiMensaje, setAiMensaje] = useState<string | null>(null);
  const [entries, setEntries] = useState<KbEntry[]>([]);
  const [kbSize, setKbSize] = useState<{ chars: number; warnAt: number; warning: boolean } | null>(null);
  const [saved, setSaved] = useState(false);
  // 036 — Por qué no se pudo encender (409 `sin_cerebro`): el mensaje del
  // servidor, tal cual, junto al interruptor.
  const [switchError, setSwitchError] = useState<string | null>(null);
  const [agendaEnabled, setAgendaEnabled] = useState(false);
  // «Quién responde»: se refresca solo, porque la última llamada del cerebro
  // externo y su /health cambian sin que nadie toque esta pantalla.
  const [brain, setBrain] = useState<BrainStatusDto | null>(null);
  const [brainAt, setBrainAt] = useState(0);

  const loadBrain = useCallback(async () => {
    const b = await fetch("/api/agent/brain-status")
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null);
    setBrain(b);
    setBrainAt(Date.now());
  }, []);

  const refetch = useCallback(async () => {
    const [p, kb, size] = await Promise.all([
      fetch("/api/agent/profile").then((r) => (r.ok ? r.json() : null)),
      fetch("/api/kb").then((r) => (r.ok ? r.json() : null)),
      fetch("/api/kb/size").then((r) => (r.ok ? r.json() : null)),
      loadBrain(),
    ]).catch(() => [null, null, null]);
    if (p) {
      setProfile(p.profile);
      setAiConfigured(p.aiConfigured);
      setAiMensaje(p.aiMensaje ?? null);
      setAgendaEnabled(p.agendaEnabled === true);
    }
    if (kb) setEntries(kb.entries);
    if (size) setKbSize(size);
  }, [loadBrain]);

  useCargar(refetch);

  useEffect(() => {
    const id = setInterval(() => void loadBrain(), 30_000);
    return () => clearInterval(id);
  }, [loadBrain]);

  if (!profile) {
    return (
      <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
        {tr("Cargando…")}</div>
    );
  }

  async function cargarPreset() {
    const ok = window.confirm(
      tr("Cargar el rol «{v0}» reemplaza las instrucciones y las reglas de escalado, y enciende todas sus herramientas. ¿Continuar?", {v0: systemText(tr.locale, ROLES.calificador.etiqueta)})
    );
    if (!ok) return;
    await fetch("/api/agent/profile/preset", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ role: "calificador" }),
    }).catch(() => null);
    setSaved(true);
    setTimeout(() => setSaved(false), 2000);
    void refetch();
  }

  async function saveProfile(patch: Partial<Profile>): Promise<boolean> {
    const res = await fetch("/api/agent/profile", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(patch),
    }).catch(() => null);
    if (!res?.ok) {
      const data = (await res?.json().catch(() => null)) as {
        error?: { message?: string };
      } | null;
      if (patch.enabled !== undefined) {
        setSwitchError(
          data?.error?.message ??
            (patch.enabled ? tr("No se pudo encender el agente.") : tr("No se pudo apagar el agente."))
        );
      }
      void refetch();
      return false;
    }
    if (patch.enabled !== undefined) setSwitchError(null);
    // 067 — El select no regresa al valor anterior mientras llega el refetch.
    if (patch.sector !== undefined) {
      const sector = patch.sector;
      setProfile((p) => (p ? { ...p, sector } : p));
    }
    setSaved(true);
    setTimeout(() => setSaved(false), 2000);
    void refetch();
    return true;
  }

  // 036 — El interruptor solo se enciende con un agente conectado (el
  // servidor lo exige igual: 409 `sin_cerebro`). Apagarlo se puede siempre:
  // un perfil que quedó encendido sin cerebro no debe quedarse atrapado.
  const brainConnected = brain?.dispatch.active === true;
  const switchDisabled = !profile.enabled && brain !== null && !brainConnected;

  // 036 — Sin llave de IA el agente conectado no tiene con qué pensar (piensa
  // por el CRM, `/api/bot/llm`). Sin agente conectado no hace falta pedirla:
  // la bandeja manual no la usa. Con el agente caído ya lo dice la tarjeta.
  const aiCallout =
    !aiConfigured && brainConnected && brain && !externalDown(brain);

  return (
    <div className="h-full overflow-y-auto">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3 sm:px-6 sm:py-4">
        <h2 className="text-[17px] font-bold tracking-tight">{tr("Agente de IA")}</h2>
        <div className="flex items-center gap-3">
          {saved && <span className="text-xs text-primary">{tr("Guardado ✓")}</span>}
          <span className="text-sm text-muted-foreground">
            {profile.enabled ? tr("Encendido") : tr("Apagado")}
          </span>
          {/* El interruptor compartido (#53): el pomo propio de aquí era
              `absolute` sin `left`, arrancaba del centro de la pista y
              encendido quedaba afuera. */}
          {/* Encender exige IA; APAGAR se puede siempre. Con la llave pausada
              (#85) el agente sigue «encendido» sin poder pensar, y un
              interruptor bloqueado dejaría al dueño sin forma de callarlo. */}
          <Switch
            checked={profile.enabled}
            disabled={switchDisabled || !puedeConfigurar}
            label={tr("Agente encendido")}
            onCheckedChange={(enabled) => void saveProfile({ enabled })}
          />
        </div>
        {(switchError || (switchDisabled && puedeConfigurar)) && (
          <p
            role={switchError ? "alert" : undefined}
            className={
              switchError
                ? "w-full text-right text-xs text-danger-text"
                : "w-full text-right text-xs text-muted-foreground"
            }
          >
            {(switchError ? systemText(tr.locale, switchError) : null) ?? tr("Se enciende cuando conectes tu agente.")}
          </p>
        )}
      </header>

      {!puedeConfigurar && <SoloLectura className="mx-4 mt-4 sm:mx-6 sm:mt-6" />}

      {brain && (
        <div className="mx-4 mt-4 sm:mx-6 sm:mt-6">
          <BrainStatusCard status={brain} now={brainAt} />
        </div>
      )}

      {aiCallout && (
        <div className="mx-4 mt-4 rounded-lg border border-brand-soft bg-brand-tint p-5 text-center sm:mx-6 sm:mt-6 sm:p-6">
          <Sparkles className="mx-auto mb-2 h-8 w-8 text-primary" />
          <p className="font-medium">
            {aiMensaje ? tr("Tu agente no puede pensar") : tr("Tu agente no tiene con qué pensar")}
          </p>
          <p className="mx-auto mt-1 max-w-md text-sm text-muted-foreground">
            {(aiMensaje ? systemText(tr.locale, aiMensaje) : null) ??
              tr("Piensa a través del CRM con la llave de Ajustes → IA: elige el proveedor, el modelo y pega tu llave, sin reiniciar nada.")}{" "}
            {tr("(Si tu agente usa su propia llave, puedes ignorar este aviso.)")}</p>
          <Link
            href="/settings/ai"
            className="mt-3 inline-block text-sm font-medium text-brand-text underline underline-offset-2"
          >
            {tr("Ir a Ajustes → IA →")}</Link>
        </div>
      )}

      <div className="grid gap-4 p-4 sm:gap-6 sm:p-6 lg:grid-cols-2">
        <RolSection
          profile={profile}
          agendaEnabled={agendaEnabled}
          puedeConfigurar={puedeConfigurar}
          onTools={(tools) => void saveProfile({ tools })}
          onPreset={() => void cargarPreset()}
        />
        <SectorSection
          profile={profile}
          cerebro={brain?.external.health ?? null}
          puedeConfigurar={puedeConfigurar}
          onSave={saveProfile}
        />
        <ProfileSection
          profile={profile}
          puedeConfigurar={puedeConfigurar}
          onSave={saveProfile}
        />
        <KbSection
          entries={entries}
          kbSize={kbSize}
          puedeConfigurar={puedeConfigurar}
          onChanged={() => void refetch()}
        />
        <AutomatizacionesPanel puedeConfigurar={puedeConfigurar} />
      </div>
    </div>
  );
}

/**
 * 034 — El rol y sus herramientas. Las respeta el agente conectado (Nea); el
 * CRM se las entrega en su perfil (`/api/bot/profile`).
 */
function RolSection({
  profile,
  agendaEnabled,
  puedeConfigurar,
  onTools,
  onPreset,
}: {
  profile: Profile;
  agendaEnabled: boolean;
  puedeConfigurar: boolean;
  onTools: (tools: ClaveHerramienta[]) => void;
  onPreset: () => void;
}) {
  const { t: tr } = useI18n();

  const rol = ROLES[profile.role as keyof typeof ROLES] ?? ROLES.calificador;
  const visibles = HERRAMIENTAS.filter((h) => !h.agenda || agendaEnabled);
  const encendida = (clave: ClaveHerramienta) => profile.tools.includes(clave);
  function cambiar(clave: ClaveHerramienta, on: boolean) {
    const siguiente = on
      ? [...profile.tools, clave]
      : profile.tools.filter((t) => t !== clave);
    onTools(siguiente);
  }

  return (
    <Card className="lg:col-span-2">
      <CardHeader>
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <CardTitle>
              {tr("Rol: {v0}", { v0: systemText(tr.locale, rol.etiqueta) })}
            </CardTitle>
            <CardDescription>{systemText(tr.locale, rol.descripcion)}</CardDescription>
          </div>
          {puedeConfigurar && (
            <Button variant="outline" size="sm" onClick={onPreset}>
              {tr("Cargar el rol {v0}", { v0: systemText(tr.locale, rol.etiqueta) })}
            </Button>
          )}
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        <ul className="grid gap-3 sm:grid-cols-2">
          {visibles.map((h) => (
            <li key={h.clave} className="flex items-start justify-between gap-3 rounded-md border p-3">
              <div>
                <p className="text-sm font-medium">{systemText(tr.locale, h.etiqueta)}</p>
                <p className="text-xs text-muted-foreground">{systemText(tr.locale, h.descripcion)}</p>
              </div>
              <Switch
                checked={h.fija ? true : encendida(h.clave)}
                disabled={h.fija === true || !puedeConfigurar}
                label={systemText(tr.locale, h.etiqueta)}
                onCheckedChange={(on) => cambiar(h.clave, on)}
              />
            </li>
          ))}
        </ul>
        <p className="text-xs text-muted-foreground">
          {tr("El agente toma los cambios en unos minutos, sin redesplegar nada.")}</p>
      </CardContent>
    </Card>
  );
}

/**
 * 067 — El sector del negocio: lo elige quien administra y activa las reglas
 * de cumplimiento del rubro. El texto de las reglas no se edita aquí: lo
 * escribe y prueba el agente conectado (en Nea, `SECTOR_PACKS`), y no se
 * debilita desde el chat ni desde el conocimiento.
 *
 * Un agente que no conoce el sector lo ignora sin fallar: por eso, si su
 * `/health` no lo anuncia, la tarjeta lo dice en vez de dar por protegido al
 * negocio.
 */
function SectorSection({
  profile,
  cerebro,
  puedeConfigurar,
  onSave,
}: {
  profile: Profile;
  cerebro: BrainHealthDto | null;
  puedeConfigurar: boolean;
  onSave: (patch: Partial<Profile>) => Promise<boolean>;
}) {
  const { t: tr } = useI18n();
  const [guardando, setGuardando] = useState<ClaveSector | null>(null);
  const [error, setError] = useState(false);
  const actual = sectorDe(guardando ?? profile.sector);

  async function elegir(sector: ClaveSector) {
    setGuardando(sector);
    setError(false);
    const ok = await onSave({ sector });
    setGuardando(null);
    setError(!ok);
  }

  return (
    <Card className="lg:col-span-2">
      <CardHeader>
        <CardTitle>{tr("Sector del negocio")}</CardTitle>
        <CardDescription>
          {tr("A qué se dedica el negocio. Algunos sectores traen reglas de cuidado que el agente sigue siempre, digan lo que digan sus instrucciones.")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="space-y-1.5">
          <Label htmlFor="agent-sector">{tr("Sector")}</Label>
          <select
            id="agent-sector"
            value={actual.clave}
            disabled={!puedeConfigurar || guardando !== null}
            aria-describedby="agent-sector-reglas"
            onChange={(e) => void elegir(e.target.value as ClaveSector)}
            className="flex h-9 w-full max-w-sm rounded-md border border-input bg-card px-3 py-1 text-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60"
          >
            {SECTORES.map((s) => (
              <option key={s.clave} value={s.clave}>
                {systemText(tr.locale, s.etiqueta)}
              </option>
            ))}
          </select>
        </div>
        <p id="agent-sector-reglas" className="text-xs text-muted-foreground">
          {systemText(tr.locale, actual.reglas)}
        </p>
        {cerebroSinSector(actual.clave, cerebro) && (
          <p role="status" data-sector-aviso className="text-xs text-warning-text">
            {tr("Tu agente conectado no confirma que conozca este sector: puede que no siga estas reglas. Si usas Nea, actualízala.")}</p>
        )}
        {error && (
          <p role="alert" className="text-xs text-destructive">
            {tr("No se pudo guardar el sector. Inténtalo de nuevo.")}</p>
        )}
      </CardContent>
    </Card>
  );
}

function ProfileSection({
  profile,
  puedeConfigurar,
  onSave,
}: {
  profile: Profile;
  puedeConfigurar: boolean;
  onSave: (patch: Partial<Profile>) => Promise<boolean>;
}) {
  const { t: tr } = useI18n();

  // El perfil guardado manda: si cambia, el formulario lo sigue (en el render).
  const [form, setForm] = useState(profile);
  const [perfilVisto, setPerfilVisto] = useState(profile);
  if (profile !== perfilVisto) {
    setPerfilVisto(profile);
    setForm(profile);
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>{tr("Comportamiento")}</CardTitle>
        <CardDescription>
          {tr("Cómo se presenta y actúa el agente al responder a tus clientes.")}</CardDescription>
      </CardHeader>
      <CardContent>
        <fieldset disabled={!puedeConfigurar} className="min-w-0 space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="agent-name">{tr("Nombre del agente")}</Label>
            <Input
              id="agent-name"
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="agent-tone">{tr("Tono")}</Label>
            <Input
              id="agent-tone"
              placeholder={tr("p. ej. cercano y directo, con usted")}
              value={form.tone ?? ""}
              onChange={(e) => setForm({ ...form, tone: e.target.value })}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="agent-instructions">{tr("Instrucciones")}</Label>
            <Textarea
              id="agent-instructions"
              rows={5}
              placeholder={tr("Qué debe y no debe hacer el agente…")}
              value={form.instructions ?? ""}
              onChange={(e) => setForm({ ...form, instructions: e.target.value })}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="agent-escalation">{tr("Reglas de escalado")}</Label>
            <Textarea
              id="agent-escalation"
              rows={3}
              placeholder={tr("Cuándo pasar la conversación a un humano…")}
              value={form.escalationRules ?? ""}
              onChange={(e) => setForm({ ...form, escalationRules: e.target.value })}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="agent-greeting">{tr("Saludo")}</Label>
            <Input
              id="agent-greeting"
              placeholder={tr("Saludo para conversaciones nuevas")}
              value={form.greeting ?? ""}
              onChange={(e) => setForm({ ...form, greeting: e.target.value })}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="agent-reactivate">Cuándo vuelve la IA</Label>
            <p className="text-[12px] text-text-3">
              Cuando tu equipo contesta o el agente pasa la conversación a una persona, la IA se
              pausa en ese chat. Si el cliente vuelve a escribir y nadie del equipo le ha escrito en
              estas horas, la IA retoma sola.
            </p>
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span>Devolver la conversación a la IA si el equipo no escribe en</span>
              <Input
                id="agent-reactivate"
                type="number"
                inputMode="numeric"
                min={1}
                max={720}
                className="h-8 w-20"
                placeholder="—"
                value={form.reactivateAfterHours ?? ""}
                onChange={(e) => {
                  const v = e.target.value.trim();
                  const n = Number(v);
                  setForm({
                    ...form,
                    reactivateAfterHours: v === "" || !Number.isFinite(n) ? null : Math.trunc(n),
                  });
                }}
              />
              <span>horas</span>
            </div>
            <p className="text-[12px] text-text-3">
              Vacío = nunca: la conversación sigue con tu equipo hasta que reactives la IA a mano.
            </p>
          </div>
          {puedeConfigurar && (
            <Button
              onClick={() => {
                // 034 — Solo lo de esta tarjeta: el formulario guarda una copia
                // del perfil de cuando se abrió, y mandarla entera pisaría las
                // herramientas cambiadas después en la tarjeta del rol.
                const { name, tone, instructions, escalationRules, greeting, reactivateAfterHours } =
                  form;
                void onSave({
                  name,
                  tone,
                  instructions,
                  escalationRules,
                  greeting,
                  reactivateAfterHours,
                });
              }}
            >
              {tr("Guardar comportamiento")}</Button>
          )}
        </fieldset>
      </CardContent>
    </Card>
  );
}

function KbSection({
  entries,
  kbSize,
  puedeConfigurar,
  onChanged,
}: {
  entries: KbEntry[];
  kbSize: { chars: number; warnAt: number; warning: boolean } | null;
  puedeConfigurar: boolean;
  onChanged: () => void;
}) {
  const { t: tr } = useI18n();

  const [question, setQuestion] = useState("");
  const [answer, setAnswer] = useState("");
  const [block, setBlock] = useState("");

  async function addQa() {
    if (!question.trim() || !answer.trim()) return;
    await fetch("/api/kb", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ kind: "qa", question, answer }),
    }).catch(() => null);
    setQuestion("");
    setAnswer("");
    onChanged();
  }

  async function addBlock() {
    if (!block.trim()) return;
    await fetch("/api/kb", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ kind: "block", content: block }),
    }).catch(() => null);
    setBlock("");
    onChanged();
  }

  async function remove(id: string) {
    await fetch(`/api/kb/${id}`, { method: "DELETE" }).catch(() => null);
    onChanged();
  }

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center justify-between">
          <div>
            <CardTitle>{tr("Knowledge base")}</CardTitle>
            <CardDescription>
              {tr("La única fuente de verdad del agente: lo que no está aquí, no lo afirma.")}</CardDescription>
          </div>
          {kbSize && (
            <Badge variant={kbSize.warning ? "warning" : "secondary"}>
              {tr("{v0} caracteres", { v0: kbSize.chars.toLocaleString(tr.intl) })}</Badge>
          )}
        </div>
        {kbSize?.warning && (
          <p className="text-xs text-warning-text">
            {tr("El conocimiento se acerca al límite del contexto del modelo (v1 lo inyecta completo en cada turno). Considera depurar entradas.")}</p>
        )}
      </CardHeader>
      <CardContent className="space-y-4">
        {puedeConfigurar && (
          <>
            <div className="space-y-2 rounded-md border p-3">
              <p className="text-sm font-medium">{tr("Nueva pregunta / respuesta")}</p>
              <Input
                placeholder={tr("Pregunta (p. ej. ¿Hacen envíos?)")}
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
              />
              <Textarea
                placeholder={tr("Respuesta")}
                rows={2}
                value={answer}
                onChange={(e) => setAnswer(e.target.value)}
              />
              <Button
                size="sm"
                onClick={() => void addQa()}
                disabled={!question.trim() || !answer.trim()}
              >
                <Plus className="h-4 w-4" /> {tr(" Agregar P/R")}</Button>
            </div>

            <div className="space-y-2 rounded-md border p-3">
              <p className="text-sm font-medium">{tr("Nuevo bloque de texto libre")}</p>
              <Textarea
                placeholder={tr("Horarios, direcciones, políticas…")}
                rows={3}
                value={block}
                onChange={(e) => setBlock(e.target.value)}
              />
              <Button size="sm" onClick={() => void addBlock()} disabled={!block.trim()}>
                <Plus className="h-4 w-4" /> {tr(" Agregar bloque")}</Button>
            </div>
          </>
        )}

        <ul className="space-y-2">
          {entries.map((e) => (
            <li key={e.id} className="flex items-start gap-2 rounded-md border p-3">
              <div className="min-w-0 flex-1 text-sm">
                {e.kind === "qa" ? (
                  <>
                    <p className="font-medium">{e.question}</p>
                    <p className="mt-0.5 text-muted-foreground">{e.answer}</p>
                  </>
                ) : (
                  <p className="whitespace-pre-wrap text-muted-foreground">{e.content}</p>
                )}
              </div>
              {puedeConfigurar && (
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={tr("Eliminar entrada")}
                  onClick={() => void remove(e.id)}
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
              )}
            </li>
          ))}
          {entries.length === 0 && (
            <p className="py-2 text-center text-xs text-muted-foreground">
              {puedeConfigurar
                ? tr("Sin entradas todavía: agrega lo que el agente debe saber.")
                : tr("Sin entradas todavía.")}</p>
          )}
        </ul>
      </CardContent>
    </Card>
  );
}
