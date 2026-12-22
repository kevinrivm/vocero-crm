import { z } from "zod";
import { isValidTimeZone } from "@/lib/time/slots";

/**
 * 085 — El catálogo: lo que una automatización PUEDE hacer.
 *
 * Es lo fijo de la pieza. El dueño elige de aquí y lo demás lo dice en
 * palabras (instrucciones y objetivo). Si lo que pide no cabe en el catálogo,
 * Claude lo dice con claridad: lo que falta se agrega aquí, no en un lienzo.
 * Puro: sin base ni red.
 */

export const DISPARADORES = ["silencio", "cita", "etapa", "manual"] as const;
export type Disparador = (typeof DISPARADORES)[number];

/** Los que un negocio puede crear hoy. `manual` es interno: el de los que programa una persona. */
export const DISPARADORES_CREABLES: readonly Disparador[] = ["silencio"];

export const LIMITES = {
  nombreMax: 80,
  objetivoMax: 500,
  instruccionesMax: 4000,
  respaldoMax: 1000,
  horasSilencioMin: 1,
  /** El motor mira las últimas 24 h, con la ventana abierta: más horas no encontraría a nadie. */
  horasSilencioMax: 23,
  horasSilencioDefecto: 3,
  diasAdelanteMin: 1,
  diasAdelanteMax: 30,
  diasAdelanteDefecto: 14,
  topeDiaMax: 1,
  topeSemanaMax: 3,
  /** Menos mensajes que esto en la conversación: no se juzga. */
  mensajesMinimos: 4,
  vistaPreviaMax: 50,
  vistaPreviaDiasMax: 30,
  valorVariableMax: 200,
  /** 085 — `conTraspaso.horasSinEquipo`. */
  horasSinEquipoMin: 2,
  horasSinEquipoMax: 23,
} as const;

export const paramsSilencio = z
  .object({
    horas: z
      .number()
      .int()
      .min(LIMITES.horasSilencioMin)
      .max(LIMITES.horasSilencioMax)
      .default(LIMITES.horasSilencioDefecto),
  })
  .strict();

export const paramsManual = z.object({}).strict();

export function esquemaDeParametros(d: Disparador) {
  if (d === "silencio") return paramsSilencio;
  if (d === "manual") return paramsManual;
  return null;
}

export const VARIABLES = ["nombre", "negocio", "producto", "monto", "texto_fijo"] as const;
export type Variable = (typeof VARIABLES)[number];

export const DESCRIPCION_VARIABLES: Record<Variable, string> = {
  nombre: "Primer nombre del contacto, limpio (sin emojis ni números)",
  negocio: "Nombre del negocio",
  producto: "Lo que el cliente quería, según la IA al leer la conversación",
  monto: "El monto del lead en el embudo, con su moneda",
  texto_fijo: "Un texto fijo que el dueño escribe (value)",
};

export const variableDePlantilla = z
  .object({
    var: z.enum(VARIABLES),
    fallback: z.string().trim().max(LIMITES.valorVariableMax).nullish(),
    value: z.string().trim().max(LIMITES.valorVariableMax).nullish(),
  })
  .strict()
  .refine((v) => v.var !== "texto_fijo" || !!v.value, {
    message: "texto_fijo necesita value",
    path: ["value"],
  });
export type VariableDePlantilla = z.infer<typeof variableDePlantilla>;

const textoOpcional = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((v) => (v ? v : null));

const camposEditables = {
  name: z.string().trim().min(1).max(LIMITES.nombreMax),
  objective: textoOpcional(LIMITES.objetivoMax),
  instructions: textoOpcional(LIMITES.instruccionesMax),
  maxDaysAhead: z.number().int().min(LIMITES.diasAdelanteMin).max(LIMITES.diasAdelanteMax),
  templateId: z.string().trim().min(1).nullish(),
  templateVars: z.array(variableDePlantilla).max(10),
  fallbackText: textoOpcional(LIMITES.respaldoMax),
  /**
   * 085 — También en una conversación traspasada, si el equipo lleva
   * `horasSinEquipo` sin escribir. null = nunca (la regla de antes).
   */
  conTraspaso: z
    .object({ horasSinEquipo: z.number().int().min(LIMITES.horasSinEquipoMin).max(LIMITES.horasSinEquipoMax) })
    .strict()
    .nullable()
    .optional(),
};

export const crearAutomatizacion = z
  .object({
    ...camposEditables,
    trigger: z.enum(DISPARADORES),
    triggerParams: z.record(z.string(), z.unknown()).default({}),
    timing: z.enum(["fijo", "ia"]).default("ia"),
    maxDaysAhead: camposEditables.maxDaysAhead.default(LIMITES.diasAdelanteDefecto),
    templateVars: camposEditables.templateVars.default([]),
  })
  .strict();

export const editarAutomatizacion = z
  .object({
    ...camposEditables,
    triggerParams: z.record(z.string(), z.unknown()),
    timing: z.enum(["fijo", "ia"]),
  })
  .partial()
  .strict();

const HORA = /^([01]\d|2[0-3]):([0-5]\d)$/;
const hora = z.string().regex(HORA, "Usa HH:MM (24 h)");

export const politicaEntrada = z
  .object({
    hoursStart: hora,
    hoursEnd: hora,
    days: z.array(z.number().int().min(1).max(7)).min(1).max(7),
    maxPerDay: z.number().int().min(1).max(LIMITES.topeDiaMax),
    maxPerWeek: z.number().int().min(1).max(LIMITES.topeSemanaMax),
    /** La zona del negocio: la misma de la agenda y de Resultados. */
    timezone: z.string().trim().refine(isValidTimeZone, "Zona horaria desconocida (usa una IANA, p. ej. America/Bogota)"),
  })
  .partial()
  .strict();

export type Politica = {
  /** Minutos desde las 0:00, en la zona del negocio. */
  inicio: number;
  fin: number;
  /** 1 = lunes … 7 = domingo. */
  dias: number[];
  topeDia: number;
  topeSemana: number;
};

export const POLITICA_DEFECTO: Politica = { inicio: 540, fin: 1200, dias: [1, 2, 3, 4, 5, 6], topeDia: 1, topeSemana: 2 };

export function minutosDeHora(h: string): number {
  const m = HORA.exec(h);
  return m ? Number(m[1]) * 60 + Number(m[2]) : NaN;
}

export function horaDeMinutos(min: number): string {
  return `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;
}

/** Pura: la política de la base con lo que llegó, validada en conjunto. */
export function mezclarPolitica(
  actual: Politica,
  cambio: z.infer<typeof politicaEntrada>
): { ok: true; politica: Politica } | { ok: false; mensaje: string } {
  const p: Politica = {
    inicio: cambio.hoursStart ? minutosDeHora(cambio.hoursStart) : actual.inicio,
    fin: cambio.hoursEnd ? minutosDeHora(cambio.hoursEnd) : actual.fin,
    dias: cambio.days ? [...new Set(cambio.days)].sort((a, b) => a - b) : actual.dias,
    topeDia: cambio.maxPerDay ?? actual.topeDia,
    topeSemana: cambio.maxPerWeek ?? actual.topeSemana,
  };
  if (p.fin - p.inicio < 60) return { ok: false, mensaje: "El horario debe durar al menos una hora y terminar después de empezar." };
  if (p.topeSemana < p.topeDia) return { ok: false, mensaje: "El tope de la semana no puede ser menor que el del día." };
  return { ok: true, politica: p };
}

/** Lo que Claude lee para saber qué se puede hacer (y qué no). */
export function catalogoParaClaude(politica: Politica, zona: { timezone: string; timezoneConfirmed: boolean }) {
  return {
    triggers: [
      {
        trigger: "silencio",
        available: true,
        description:
          "Se despierta cuando el cliente lleva `horas` sin escribir y la última palabra fue del negocio. La IA lee la conversación completa y decide, según las instrucciones, si retomar y qué día (por ejemplo, el día que el cliente prometió pagar).",
        params: { horas: { type: "integer", min: LIMITES.horasSilencioMin, max: LIMITES.horasSilencioMax, default: LIMITES.horasSilencioDefecto } },
        timing: ["ia"],
      },
      {
        trigger: "cita",
        available: false,
        description: "Antes o después de una cita agendada (recordatorios, «¿cómo te fue?»). Llega en una fase siguiente; hoy no está disponible.",
      },
      {
        trigger: "etapa",
        available: false,
        description: "Cuando el lead entra a una etapa del embudo (por ejemplo, pedir una reseña al pasar a Entregado). Llega en una fase siguiente.",
      },
      {
        trigger: "manual",
        available: true,
        description: "Un seguimiento suelto para una conversación, con POST /api/v1/followups («recuérdale a Juan el viernes»; exige el permiso send). No se crea con create_automation.",
      },
    ],
    variables: VARIABLES.map((v) => ({ var: v, description: DESCRIPCION_VARIABLES[v] })),
    limits: {
      nameMax: LIMITES.nombreMax,
      objectiveMax: LIMITES.objetivoMax,
      instructionsMax: LIMITES.instruccionesMax,
      fallbackTextMax: LIMITES.respaldoMax,
      maxDaysAhead: { min: LIMITES.diasAdelanteMin, max: LIMITES.diasAdelanteMax, default: LIMITES.diasAdelanteDefecto },
      maxPerDay: { max: LIMITES.topeDiaMax },
      maxPerWeek: { max: LIMITES.topeSemanaMax },
      previewMaxConversations: LIMITES.vistaPreviaMax,
      conTraspaso: { horasSinEquipo: { min: LIMITES.horasSinEquipoMin, max: LIMITES.horasSinEquipoMax }, default: null },
    },
    policy: {
      hoursStart: horaDeMinutos(politica.inicio),
      hoursEnd: horaDeMinutos(politica.fin),
      days: politica.dias,
      maxPerDay: politica.topeDia,
      maxPerWeek: politica.topeSemana,
      ...zona,
    },
    fixedRules: [
      "Nunca le escribe a quien pidió que no le escriban, ni en quejas o soporte, ni a un lead ganado o perdido, ni si alguien apagó la IA a mano en esa conversación o en el contacto.",
      "Tampoco a una conversación en manos de una persona, salvo que la automatización tenga conTraspaso: entonces sí, cuando el equipo lleva horasSinEquipo sin escribirle. Un traspaso por hostilidad nunca. Al enviar no quita el traspaso ni reactiva la IA.",
      "Una sola cosa programada por conversación a la vez, y los topes por contacto cuentan todas las automatizaciones juntas.",
      "Solo dentro del horario y los días del negocio, en su zona horaria.",
      "Se cancela sola si el cliente escribe, si alguien del equipo contesta o si el lead se cierra antes de la hora.",
      "Con la ventana de 24 h abierta, la IA redacta el mensaje en ese momento; si falla, sale el texto de respaldo. Con la ventana cerrada solo sale la plantilla aprobada elegida; si no hay, no sale nada.",
      "Nace apagada. Encenderla le escribe a clientes reales: la enciende el dueño en Agente → Automatizaciones, después de ver la vista previa.",
    ],
  };
}
