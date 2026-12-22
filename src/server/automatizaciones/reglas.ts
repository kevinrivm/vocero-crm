import { wallClock } from "@/lib/time/calendar";
import { LIMITES, type Politica } from "./catalogo";

/**
 * 085 — Las reglas fijas: lo que ninguna instrucción del dueño puede saltar
 * (spec, «Reglas fijas»). Puras: el motor les pasa lo que leyó de la base.
 */

export type MotivoParaNoActuar =
  | "prueba"
  | "pausa_manual"
  | "en_manos_de_persona"
  | "equipo_reciente"
  | "lead_cerrado"
  | "opt_out"
  | "contacto_archivado"
  | "pocos_mensajes"
  | "ya_hay_uno"
  | "tope_contacto"
  | "canal_sin_ventana";

export type EstadoParaReglas = {
  isTest: boolean;
  channel: string;
  handoffAt: Date | null;
  /** 085 — Para distinguir la pausa a mano del traspaso (regla 2). */
  aiEnabled: boolean;
  aiPausedUntil: Date | null;
  aiPausedByHandAt: Date | null;
  handoffReason: string | null;
  /** 076 — La última vez que una persona del equipo le escribió. */
  lastTeamOutAt: Date | null;
  /** 027 — «El agente no le responde a esta persona», en el contacto. */
  contactoPausado: boolean;
  /** 085 — `automation.con_traspaso_horas`; null = nunca con traspaso. */
  conTraspasoHoras: number | null;
  /** `kind` de la etapa del lead; null sin lead. */
  stageKind: "open" | "won" | "lost" | null;
  optOut: boolean;
  /** Alguien lo sacó de la lista; vuelve solo si escribe. */
  archivado: boolean;
  /** Mensajes de la conversación (de cualquiera). */
  mensajes: number;
  /** ¿Ya tiene algo `programado` o `enviando`, de cualquier automatización? */
  tieneActivo: boolean;
};

/** Canales con ventana de 24 h donde sabemos mandar texto o plantilla. */
const CANALES = new Set(["whatsapp", "instagram", "messenger"]);

/**
 * El primer motivo por el que NO se actúa, o null. `para` distingue antes de
 * juzgar (cuenta los mensajes y si ya hay uno programado) de la revisión final
 * antes de enviar (la fila que se revisa es la activa, así que no cuenta).
 */
export function motivoParaNoActuar(
  e: EstadoParaReglas,
  para: "juzgar" | "enviar",
  ahora: Date = new Date()
): MotivoParaNoActuar | null {
  if (e.isTest) return "prueba";
  if (!CANALES.has(e.channel)) return "canal_sin_ventana";
  if (e.optOut) return "opt_out";
  if (e.archivado) return "contacto_archivado";
  if (pausadaAMano(e, ahora)) return "pausa_manual";
  const traspaso = motivoPorTraspaso(e, ahora);
  if (traspaso) return traspaso;
  if (e.stageKind === "won" || e.stageKind === "lost") return "lead_cerrado";
  if (para === "juzgar") {
    if (e.mensajes < LIMITES.mensajesMinimos) return "pocos_mensajes";
    if (e.tieneActivo) return "ya_hay_uno";
  }
  return null;
}

/** Traspasos de los que nunca se vuelve sola: ni con `con_traspaso_horas`. */
const TRASPASOS_FIRMES = new Set(["hostilidad"]);
const HORA_MS = 3_600_000;

/**
 * 085 — Una persona apagó la IA a mano: ninguna automatización escribe
 * encima. Vale con o sin traspaso. La pausa con fecha solo mientras sigue
 * vigente; la indefinida hasta que alguien la encienda. Las conversaciones
 * pausadas antes de esta versión no tienen `aiPausedByHandAt`: una IA apagada sin
 * traspaso y sin fecha también es pausa indefinida a mano.
 */
export function pausadaAMano(e: EstadoParaReglas, ahora: Date): boolean {
  if (e.contactoPausado) return true;
  if (e.aiPausedUntil) return e.aiPausedUntil.getTime() > ahora.getTime();
  if (e.aiEnabled) return false;
  if (e.aiPausedByHandAt) return true;
  return !e.handoffAt;
}

/**
 * 085 — La conversación está en manos de una persona. Sin `conTraspasoHoras`,
 * nunca. Con él, se puede si el traspaso (o la última salida
 * del equipo, lo más reciente) fue hace al menos esas horas.
 */
function motivoPorTraspaso(e: EstadoParaReglas, ahora: Date): MotivoParaNoActuar | null {
  if (!e.handoffAt) return null;
  if (e.conTraspasoHoras === null) return "en_manos_de_persona";
  if (e.handoffReason && TRASPASOS_FIRMES.has(e.handoffReason)) return "en_manos_de_persona";
  const ultima = Math.max(e.handoffAt.getTime(), e.lastTeamOutAt?.getTime() ?? 0);
  if (ahora.getTime() - ultima < e.conTraspasoHoras * HORA_MS) return "equipo_reciente";
  return null;
}

/**
 * ¿Cabe otro envío a este contacto? Cuenta lo que ya SALIÓ (`sentAt`) de
 * todas las automatizaciones: hoy en la zona del negocio, y en 7 días.
 */
export function dentroDeTopes(enviados: readonly Date[], ahora: Date, zona: string, politica: Politica): boolean {
  const hoy = wallClock(ahora, zona).day;
  const semana = ahora.getTime() - 7 * 86_400_000;
  const delDia = enviados.filter((d) => wallClock(d, zona).day === hoy).length;
  const deLaSemana = enviados.filter((d) => d.getTime() > semana).length;
  return delDia < politica.topeDia && deLaSemana < politica.topeSemana;
}

/** Lo que se le dice a una persona por cada motivo. */
export const MOTIVOS_LEGIBLES: Record<string, string> = {
  prueba: "es una conversación de prueba",
  canal_sin_ventana: "su canal no admite seguimientos",
  opt_out: "el contacto pidió que no le escriban",
  contacto_archivado: "el contacto está archivado",
  en_manos_de_persona: "la conversación está en manos de una persona",
  pausa_manual: "alguien apagó la IA en esta conversación",
  equipo_reciente: "alguien del equipo le escribió hace poco",
  lead_cerrado: "el lead ya está ganado o perdido",
  pocos_mensajes: "la conversación es muy corta",
  ya_hay_uno: "ya hay un seguimiento programado",
  tope_contacto: "el contacto llegó al tope de seguimientos",
  cliente_escribio: "el cliente escribió antes",
  persona_contesto: "alguien del equipo contestó",
  cancelado_a_mano: "alguien lo canceló",
  automatizacion_apagada: "se apagó la automatización",
  automatizacion_borrada: "se borró la automatización",
  caducado: "pasó más de un día de la hora y ya no tenía sentido",
  plantilla_no_aprobada: "no hay una plantilla aprobada para la ventana cerrada",
  sin_respaldo: "la IA no pudo redactar y no hay texto de respaldo",
  sin_ventana_ni_plantilla: "la ventana está cerrada y no hay plantilla",
  variables_no_cuadran: "las variables de la plantilla no cuadran",
  conversacion_borrada: "se borró la conversación",
  envio_fallido: "no se pudo enviar",
  envio_incierto: "no se sabe si llegó: revisa el chat antes de escribirle",
};

/** El motivo en palabras; el que no está en la lista (lo escribió la IA) va tal cual. */
export function motivoLegible(motivo: string | null): string | null {
  if (!motivo) return null;
  if (motivo.startsWith("variable_faltante:")) return "falta un dato de la plantilla y no tiene respaldo";
  if (motivo.startsWith("error:")) return "la IA no pudo leer la conversación";
  return MOTIVOS_LEGIBLES[motivo] ?? motivo;
}
