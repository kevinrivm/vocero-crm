import { wallClock } from "@/lib/time/calendar";
import { zonedWallClockToUtc } from "@/lib/time/slots";
import type { Politica } from "./catalogo";

/**
 * 085 — Días y horas en la zona del negocio.
 *
 * El modelo NO calcula fechas: se le da la lista de días permitidos con
 * su nombre en español y elige uno; la hora sale de una franja. Así la fecha
 * se puede validar y ninguna cae a las 3 de la mañana. Puro.
 */

export type Franja = "manana" | "mediodia" | "tarde";

/** Minuto del día de cada franja, antes de ajustarlo al horario del negocio. */
const MINUTO_DE_FRANJA: Record<Franja, number> = { manana: 10 * 60 + 30, mediodia: 13 * 60, tarde: 17 * 60 };

/** Margen antes del cierre del horario: lo que sale después ya no sale ese día. */
const MARGEN_FIN = 30;

const DIAS_CORTOS = ["lun", "mar", "mié", "jue", "vie", "sáb", "dom"];
const DIAS_LARGOS = ["lunes", "martes", "miércoles", "jueves", "viernes", "sábado", "domingo"];
const MESES = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];

/** 1 = lunes … 7 = domingo, de un día `YYYY-MM-DD`. */
export function diaDeLaSemana(dia: string): number {
  const d = new Date(`${dia}T12:00:00Z`).getUTCDay();
  return d === 0 ? 7 : d;
}

export function sumarDias(dia: string, n: number): string {
  const d = new Date(`${dia}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** «vie 11-dic». */
export function etiquetaDia(dia: string): string {
  const [, m, d] = dia.split("-");
  return `${DIAS_CORTOS[diaDeLaSemana(dia) - 1]} ${Number(d)}-${MESES[Number(m) - 1]}`;
}

/** «viernes 11 de dic». Para el prompt: el modelo reconoce mejor el día completo. */
export function etiquetaDiaLarga(dia: string): string {
  const [, m, d] = dia.split("-");
  return `${DIAS_LARGOS[diaDeLaSemana(dia) - 1]} ${Number(d)} de ${MESES[Number(m) - 1]}`;
}

/** «vie 11-dic, 11:00» de un instante, en la zona. */
export function etiquetaLocal(instante: Date, zona: string): string {
  const { day, minutes } = wallClock(instante, zona);
  return `${etiquetaDia(day)}, ${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

function aInstante(dia: string, minuto: number, zona: string): Date {
  const hhmm = `${String(Math.floor(minuto / 60)).padStart(2, "0")}:${String(minuto % 60).padStart(2, "0")}`;
  return zonedWallClockToUtc(dia, hhmm, zona) ?? new Date(`${dia}T${hhmm}:00Z`);
}

/**
 * ¿Se puede escribir en este instante? El motor lo comprueba al enviar: si el
 * servidor estuvo apagado y vuelve de noche, lo que venció no sale a esa hora.
 */
export function dentroDeHorario(ahora: Date, zona: string, politica: Politica): boolean {
  const { day, minutes } = wallClock(ahora, zona);
  return politica.dias.includes(diaDeLaSemana(day)) && minutes >= politica.inicio && minutes < politica.fin;
}

export type DiaPermitido = { dia: string; etiqueta: string; esHoy: boolean };

/**
 * Los días entre los que la IA puede elegir: desde hoy (si todavía queda
 * horario) hasta `maxDias` adelante, solo días hábiles del negocio.
 */
export function diasPermitidos(ahora: Date, zona: string, politica: Politica, maxDias: number): DiaPermitido[] {
  const { day: hoy, minutes } = wallClock(ahora, zona);
  const fuera: DiaPermitido[] = [];
  for (let i = 0; i <= maxDias; i++) {
    const dia = sumarDias(hoy, i);
    if (!politica.dias.includes(diaDeLaSemana(dia))) continue;
    if (i === 0 && minutes >= politica.fin - MARGEN_FIN) continue;
    fuera.push({ dia, etiqueta: etiquetaDiaLarga(dia), esHoy: i === 0 });
  }
  return fuera;
}

/**
 * El primer instante permitido en o después de `fecha`: si cae fuera del
 * horario o en día no hábil, se corre al inicio del siguiente día hábil.
 */
export function aplicarHorario(fecha: Date, zona: string, politica: Politica): Date {
  const { day, minutes } = wallClock(fecha, zona);
  for (let i = 0; i < 15; i++) {
    const dia = sumarDias(day, i);
    if (!politica.dias.includes(diaDeLaSemana(dia))) continue;
    if (i === 0) {
      if (minutes < politica.inicio) return aInstante(dia, politica.inicio, zona);
      if (minutes < politica.fin - MARGEN_FIN) return fecha;
      continue;
    }
    return aInstante(dia, politica.inicio, zona);
  }
  return fecha;
}

/**
 * El instante de una franja en un día, dentro del horario. Si es hoy y la
 * franja ya pasó, lo antes posible (dentro de 10 minutos).
 */
export function horaDeFranja(dia: string, franja: Franja, zona: string, politica: Politica, ahora: Date): Date {
  const minuto = Math.min(Math.max(MINUTO_DE_FRANJA[franja], politica.inicio), politica.fin - MARGEN_FIN - 1);
  const instante = aInstante(dia, minuto, zona);
  if (instante.getTime() > ahora.getTime()) return aplicarHorario(instante, zona, politica);
  return aplicarHorario(new Date(ahora.getTime() + 10 * 60_000), zona, politica);
}
