/**
 * 085 — Lo que la pantalla necesita saber de una automatización y de un
 * seguimiento programado. Las respuestas salen de
 * `src/server/automatizaciones/servicio.ts`. Puro: sin base ni red.
 */

export type VariableUi = {
  var: "nombre" | "negocio" | "producto" | "monto" | "texto_fijo";
  fallback?: string | null;
  value?: string | null;
};

export type AutomatizacionDto = {
  id: string;
  name: string;
  trigger: string;
  triggerParams: { horas?: number };
  objective: string | null;
  instructions: string | null;
  maxDaysAhead: number;
  template: { id: string; name: string; language: string; status: string } | null;
  templateVars: VariableUi[];
  fallbackText: string | null;
  conTraspaso: { horasSinEquipo: number } | null;
  enabled: boolean;
  origin: string;
  stats: { programados: number; enviados7d: number; descartados7d: number };
  readiness: { ok: boolean; code: string; message: string }[];
};

export type SeguimientoDto = {
  id: string;
  automationName: string | null;
  conversationId: string;
  contact: { id: string; name: string | null; phone: string | null };
  status: string;
  dueAt: string | null;
  reason: string | null;
  signal: string | null;
  statusReasonText: string | null;
  /** Va en una conversación que lleva una persona del equipo. */
  enConversacionDelEquipo?: { horas: number };
};

export type PoliticaDto = {
  hoursStart: string;
  hoursEnd: string;
  days: number[];
  maxPerDay: number;
  maxPerWeek: number;
  timezone: string;
  /** false = nadie la ha elegido: es la de por defecto y no se puede encender nada. */
  timezoneConfirmed: boolean;
};

/** «Mexico City» de «America/Mexico_City». */
export function ciudadDeZona(zona: string): string {
  return (zona.split("/").pop() ?? zona).replaceAll("_", " ");
}

/** Lo que pide que alguien lo mire. Pasada una semana de su día ya no se enseña. */
export const ESTADOS_DE_ATENCION = ["atencion", "fallido", "incierto"];
export function pideAtencion(s: { status: string; dueAt: string | null }, ahora = Date.now()): boolean {
  return ESTADOS_DE_ATENCION.includes(s.status) && !!s.dueAt && ahora - Date.parse(s.dueAt) < 7 * 86_400_000;
}

/** «vie 11 dic, 10:30» en el idioma de la pantalla y la zona del NEGOCIO. */
export function fechaDeSeguimiento(iso: string | null, zona: string, intl: string): string {
  if (!iso) return "";
  return new Intl.DateTimeFormat(intl, {
    timeZone: zona,
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(iso));
}

/** «vie 11 dic» de un día YYYY-MM-DD, en el idioma de la pantalla. */
export function fechaCorta(dia: string, intl: string): string {
  return new Intl.DateTimeFormat(intl, { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" }).format(
    new Date(`${dia}T12:00:00Z`)
  );
}

/** Día de la semana ISO (1 = lunes … 7 = domingo) en corto, en ese idioma. */
export function diaCorto(iso: number, intl: string): string {
  // 2024-01-01 fue lunes.
  return new Intl.DateTimeFormat(intl, { timeZone: "UTC", weekday: "short" }).format(
    new Date(Date.UTC(2024, 0, iso, 12))
  );
}

/** El mensaje de error que mandó el servidor, o null si no trajo ninguno. */
export async function errorDelServidor(res: Response | null): Promise<string | null> {
  const data = (await res?.json().catch(() => null)) as { error?: { message?: string } } | null;
  return data?.error?.message ?? null;
}
